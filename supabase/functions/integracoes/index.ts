// Ponte entre o PanicBoard e os serviços de fora: Jira Cloud, agendas (link iCal ou o botão do Google) e a IA (Gemini, com a chave de cada pessoa).
// O navegador não consegue chamar esses serviços direto (eles não liberam CORS) e não deve ver os tokens:
// esta função guarda o segredo, testa a conexão antes de salvar e só devolve os dados. Nada é escrito no Jira.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (dados: unknown, status = 200) => new Response(JSON.stringify(dados), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

/** erro com mensagem para a pessoa (vai para a tela) */
class Falha extends Error {
  constructor(msg: string, readonly status = 400) { super(msg); }
}

const SITE = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/;
const JQL_PADRAO = 'assignee = currentUser() AND (statusCategory != Done OR updated >= -14d) ORDER BY updated DESC';
const CAMPOS = 'summary,status,priority,duedate,description,project,issuetype,assignee,reporter,labels,created,updated,parent';
const MAX_TAREFAS = 500;
const MAX_ICS = 15 * 1024 * 1024;
const TEMPO = 20_000;

const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/* ---------- Jira ---------- */

interface Jira { site: string; email: string; token: string; jql: string }

async function chamarJira(j: Jira, caminho: string | URL) {
  const r = await fetch(new URL(caminho, `https://${j.site}`), {
    headers: { Authorization: `Basic ${base64(`${j.email}:${j.token}`)}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TEMPO),
  });
  if (r.status === 401 || r.status === 403) throw new Falha('O Jira recusou o e-mail ou o token. Confira os dois (o token pode ter vencido).');
  if (r.status === 404) throw new Falha('Não achei esse Jira. Confira o endereço.');
  if (r.status === 400) {
    const e = await r.json().catch(() => ({}));
    throw new Falha(`O Jira não aceitou a busca: ${(e.errorMessages ?? []).join(' ') || 'confira a JQL'}`);
  }
  if (!r.ok) throw new Falha(`O Jira respondeu ${r.status}. Tente de novo em alguns minutos.`, 502);
  return r.json();
}

async function tarefasDoJira(j: Jira, max = MAX_TAREFAS) {
  const tarefas: { key: string; fields: unknown }[] = [];
  let pagina: string | undefined;
  do {
    const u = new URL('/rest/api/3/search/jql', `https://${j.site}`);
    u.searchParams.set('jql', j.jql);
    u.searchParams.set('fields', CAMPOS);
    u.searchParams.set('maxResults', String(Math.min(100, max)));
    if (pagina) u.searchParams.set('nextPageToken', pagina);
    const d = await chamarJira(j, u);
    for (const i of d.issues ?? []) tarefas.push({ key: i.key, fields: i.fields });
    pagina = d.isLast === false ? d.nextPageToken : undefined;
  } while (pagina && tarefas.length < max);
  return tarefas.slice(0, max);
}

/* ---------- agenda (iCal) ---------- */

/** só https para fora: nada de localhost, IP direto ou nome de rede interna */
function linkPermitido(texto: string): URL {
  let u: URL;
  try { u = new URL(texto.trim().replace(/^webcal:\/\//i, 'https://')); } catch { throw new Falha('Esse link não parece um endereço. Copie o link iCal inteiro.'); }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== 'https:') throw new Falha('Use o link que começa com https://.');
  if (h === 'localhost' || /^[\d.]+$/.test(h) || h.startsWith('[') || !h.includes('.') || /\.(local|internal|localhost)$/.test(h)) throw new Falha('Esse endereço não é permitido.');
  return u;
}

async function lerIcs(link: string): Promise<string> {
  let u = linkPermitido(link);
  let r: Response | undefined;
  // segue até 3 redirecionamentos, conferindo cada destino
  for (let n = 0; n < 4; n++) {
    r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(TEMPO), headers: { Accept: 'text/calendar' } });
    if (r.status < 300 || r.status >= 400) break;
    const destino = r.headers.get('location');
    await r.body?.cancel();
    if (!destino || n === 3) throw new Falha('O link da agenda redireciona demais.');
    u = linkPermitido(new URL(destino, u).toString());
  }
  if (!r || r.status === 404 || r.status === 401 || r.status === 403) throw new Falha('A agenda não abriu com esse link. Ele pode ter sido trocado: copie o link de novo.');
  if (!r.ok) throw new Falha(`A agenda respondeu ${r.status}. Tente de novo em alguns minutos.`, 502);
  // lê com limite de tamanho
  const leitor = r.body!.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.length;
    if (total > MAX_ICS) { await leitor.cancel(); throw new Falha('A agenda é grande demais para ler.'); }
    partes.push(value);
  }
  const bytes = new Uint8Array(total);
  partes.reduce((pos, p) => { bytes.set(p, pos); return pos + p.length; }, 0);
  const texto = new TextDecoder().decode(bytes);
  if (!texto.replace(/^﻿/, '').trimStart().startsWith('BEGIN:VCALENDAR')) throw new Falha('Esse link não é de uma agenda iCal. Use o "endereço secreto no formato iCal".');
  return texto;
}

/* ---------- Google Agenda (botão) ---------- */
// OAuth com o cliente que quem instala cria no Google Cloud (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET nos segredos da função).
// O Google devolve a pessoa para o próprio PanicBoard (endereço cadastrado no cliente), e o app manda o código para cá.
// O "state" assinado leva quem pediu: só a mesma conta do PanicBoard conclui. O token guardado só lê os eventos.

const ESCOPO_GOOGLE = 'https://www.googleapis.com/auth/calendar.events.readonly';
const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function chavesGoogle() {
  const id = Deno.env.get('GOOGLE_CLIENT_ID'), segredo = Deno.env.get('GOOGLE_CLIENT_SECRET');
  if (!id || !segredo) throw new Falha('O botão do Google não está ligado neste PanicBoard (faltam as chaves do Google na função). Use o link iCal ou veja o README.');
  return { id, segredo };
}

async function assinar(segredo: string, texto: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(segredo), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(texto)));
}

/** volta: o endereço do PanicBoard (https, ou localhost no desenvolvimento), sem # nem ? */
function voltaPermitida(texto: string) {
  let u: URL;
  try { u = new URL(texto); } catch { throw new Falha('Endereço de volta inválido.'); }
  const local = u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !local) || u.search || u.hash || u.username) throw new Falha('Endereço de volta inválido.');
  return u.toString();
}

async function googleInicio(uid: string, volta: string) {
  const { id, segredo } = chavesGoogle();
  const r = voltaPermitida(volta);
  const n = crypto.randomUUID();
  const dados = b64url(enc.encode(JSON.stringify({ u: uid, r, n, e: Date.now() + 15 * 60e3 })));
  const state = `pbg.${dados}.${await assinar(segredo, dados)}`;
  const verificador = await assinar(segredo, `pkce:${n}`);
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  for (const [k, v] of Object.entries({
    client_id: id, redirect_uri: r, response_type: 'code', scope: ESCOPO_GOOGLE, access_type: 'offline', prompt: 'consent', state,
    code_challenge: b64url(await crypto.subtle.digest('SHA-256', enc.encode(verificador))), code_challenge_method: 'S256',
  })) u.searchParams.set(k, v);
  return { url: u.toString() };
}

async function tokenGoogle(corpo: Record<string, string>) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(corpo), signal: AbortSignal.timeout(TEMPO) });
  const d = await r.json().catch(() => ({}));
  if (d.error === 'invalid_grant') throw new Falha(corpo.grant_type === 'refresh_token'
    ? 'O Google desconectou esta agenda (a permissão foi retirada). Remova e conecte de novo.'
    : 'O Google não aceitou o retorno (pode ter demorado demais). Tente conectar de novo.');
  if (d.error === 'invalid_client') throw new Falha('O Google não reconheceu as chaves desta instalação (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET da função).', 502);
  if (!r.ok || !d.access_token) throw new Falha(`O Google respondeu ${r.status}. Tente de novo em alguns minutos.`, 502);
  return d as { access_token: string; refresh_token?: string; scope?: string };
}

async function acessoGoogle(refresh: string) {
  const { id, segredo } = chavesGoogle();
  return (await tokenGoogle({ client_id: id, client_secret: segredo, refresh_token: refresh, grant_type: 'refresh_token' })).access_token;
}

const CAMPOS_GOOGLE = 'summary,nextPageToken,items(id,status,eventType,summary,description,location,start,end,hangoutLink,conferenceData/entryPoints(entryPointType,uri),attendees(self,responseStatus))';

/** eventos da agenda principal entre de e ate, com as repetições já abertas */
async function eventosGoogle(acesso: string, de: number, ate: number, max = 2500) {
  const itens: unknown[] = [];
  let conta = '', pagina: string | undefined;
  do {
    const u = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
    for (const [k, v] of Object.entries({ singleEvents: 'true', orderBy: 'startTime', timeMin: new Date(de).toISOString(), timeMax: new Date(ate).toISOString(), maxResults: String(Math.min(250, max)), fields: CAMPOS_GOOGLE })) u.searchParams.set(k, v);
    if (pagina) u.searchParams.set('pageToken', pagina);
    const r = await fetch(u, { headers: { Authorization: `Bearer ${acesso}` }, signal: AbortSignal.timeout(TEMPO) });
    if (r.status === 401 || r.status === 403) throw new Falha('O Google não deixou ler a agenda. Remova e conecte de novo, marcando a permissão de ver os eventos.');
    if (!r.ok) throw new Falha(`O Google Agenda respondeu ${r.status}. Tente de novo em alguns minutos.`, 502);
    const d = await r.json();
    conta ||= String(d.summary ?? '');
    itens.push(...(d.items ?? []));
    pagina = d.nextPageToken;
  } while (pagina && itens.length < max);
  return { conta, itens: itens.slice(0, max) };
}

async function googleConcluir(db: SupabaseClient, uid: string, c: Record<string, unknown>) {
  const { id, segredo } = chavesGoogle();
  const [prefixo, dados, assinatura] = String(c.state ?? '').split('.');
  if (prefixo !== 'pbg' || !dados || assinatura !== await assinar(segredo, dados)) throw new Falha('Retorno do Google inválido. Tente conectar de novo.');
  const st = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(dados.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0))));
  if (st.u !== uid) throw new Falha('Essa conexão foi começada por outra conta do PanicBoard.', 403);
  if (Date.now() > st.e) throw new Falha('A conexão com o Google demorou demais. Tente de novo.');
  if (c.erro) throw new Falha(c.erro === 'access_denied' ? 'Você não deu a permissão no Google. Nada foi conectado.' : 'O Google não completou a conexão. Tente de novo.');
  const t = await tokenGoogle({
    code: String(c.code ?? ''), client_id: id, client_secret: segredo, redirect_uri: st.r, grant_type: 'authorization_code', code_verifier: await assinar(segredo, `pkce:${st.n}`),
  });
  if (!(t.scope ?? '').split(' ').includes(ESCOPO_GOOGLE)) throw new Falha('Falta a permissão de ver os eventos da agenda: conecte de novo e marque essa opção no Google.');
  if (!t.refresh_token) throw new Falha('O Google não mandou a permissão duradoura. Tente conectar de novo.', 502);
  const agora = Date.now();
  const { conta } = await eventosGoogle(t.access_token, agora, agora + 24 * 3600e3, 1); // testa a leitura
  const nome = (conta || 'Google Agenda').slice(0, 80);
  const ja = (await minhas(db, uid, 'agenda')).find((l) => l.config.fonte === 'google' && l.nome === nome);
  const cor = /^#[0-9a-f]{6}$/.test(String(c.cor)) ? String(c.cor) : '#3b6fa3';
  const q = ja
    ? db.from('integracoes').update({ segredo: t.refresh_token }).eq('user_id', uid).eq('id', ja.id)
    : db.from('integracoes').insert({ user_id: uid, tipo: 'agenda', nome, config: { fonte: 'google', cor }, segredo: t.refresh_token });
  const { data, error } = await q.select('id, tipo, nome, config, criado');
  if (error) throw error;
  return { integracoes: data };
}

/* ---------- ações ---------- */

interface Linha { id: string; tipo: 'jira' | 'agenda' | 'ia'; nome: string; config: Record<string, string>; segredo: string }

async function minhas(db: SupabaseClient, uid: string, tipo: Linha['tipo']): Promise<Linha[]> {
  const { data, error } = await db.from('integracoes').select('id, tipo, nome, config, segredo').eq('user_id', uid).eq('tipo', tipo).order('criado');
  if (error) throw error;
  return data as Linha[];
}

const limparSite = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

/**
 * Jira: um e-mail pode estar em vários Jiras (várias empresas). Uma conexão por endereço, todas com o mesmo token,
 * e cada endereço é testado antes. Sem token, usa o já salvo para o mesmo e-mail.
 */
async function salvarJira(db: SupabaseClient, uid: string, s: (k: string) => string, c: Record<string, unknown>) {
  const sites = [...new Set(s('sites').split(/[\s,;]+/).map(limparSite).filter(Boolean))];
  if (!sites.length) throw new Falha('Escreva o endereço do Jira, como empresa.atlassian.net.');
  const ruim = sites.find((x) => !SITE.test(x));
  if (ruim) throw new Falha(`${ruim} não é um endereço do Jira Cloud (como empresa.atlassian.net).`);
  const email = s('email');
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Falha('Escreva o e-mail da sua conta do Jira.');
  const ja = (await minhas(db, uid, 'jira')).filter((l) => l.config.email?.toLowerCase() === email.toLowerCase());
  const token = s('segredo') || ja[0]?.segredo || '';
  if (!token) throw new Falha('Cole o token de API do Jira.');
  const jql = s('jql') || JQL_PADRAO;
  // "só alguns projetos": cada Jira tem a sua JQL, porque a chave de um projeto não existe nos outros Jiras
  const jqls = c.jqls && typeof c.jqls === 'object' ? c.jqls as Record<string, unknown> : {};
  const jqlDe = (site: string) => String(jqls[site] ?? '').trim() || jql;
  const novos = sites.filter((x) => !ja.some((l) => l.config.site === x));
  if (!novos.length) throw new Falha(sites.length === 1 ? 'Esse Jira já está conectado.' : 'Esses Jiras já estão conectados.');
  // testa todos antes de guardar qualquer um
  const linhas = await Promise.all(novos.map(async (site) => {
    const j: Jira = { site, email, token, jql: jqlDe(site) };
    try {
      const eu = await chamarJira(j, '/rest/api/3/myself');
      await tarefasDoJira(j, 1); // a busca também precisa funcionar
      return { user_id: uid, tipo: 'jira' as const, nome: site, config: { site, email, jql: jqlDe(site), quem: String(eu.displayName ?? email) }, segredo: token };
    } catch (e) {
      if (e instanceof Falha && novos.length > 1) throw new Falha(`${site}: ${e.message}`, e.status);
      throw e;
    }
  }));
  const { data, error } = await db.from('integracoes').insert(linhas).select('id, tipo, nome, config, criado');
  if (error) throw error;
  return { integracoes: data };
}

async function salvar(db: SupabaseClient, uid: string, c: Record<string, unknown>) {
  const s = (k: string) => String(c[k] ?? '').trim();
  if (c.tipo === 'jira') return salvarJira(db, uid, s, c);
  if (c.tipo === 'ia') return salvarIa(db, uid, s('segredo'));
  if (c.tipo !== 'agenda') throw new Falha('Tipo de integração desconhecido.');
  const link = linkPermitido(s('segredo')).toString();
  await lerIcs(link);
  const cor = /^#[0-9a-f]{6}$/.test(s('cor')) ? s('cor') : '#3b6fa3';
  const { data, error } = await db.from('integracoes')
    .insert({ user_id: uid, tipo: 'agenda', nome: s('nome').slice(0, 80) || 'Agenda', config: { cor }, segredo: link })
    .select('id, tipo, nome, config, criado');
  if (error) throw error;
  return { integracoes: data };
}

/** os projetos que a conta vê em cada Jira, para escolher quais tarefas trazer; sem token, usa o já salvo para o e-mail */
async function jiraProjetos(db: SupabaseClient, uid: string, c: Record<string, unknown>) {
  const s = (k: string) => String(c[k] ?? '').trim();
  const sites = [...new Set(s('sites').split(/[\s,;]+/).map(limparSite).filter(Boolean))].slice(0, 10);
  const ruim = sites.find((x) => !SITE.test(x));
  if (!sites.length || ruim) throw new Falha(ruim ? `${ruim} não é um endereço do Jira Cloud (como empresa.atlassian.net).` : 'Escreva o endereço do Jira.');
  const email = s('email');
  const token = s('segredo') || (await minhas(db, uid, 'jira')).find((l) => l.config.email?.toLowerCase() === email.toLowerCase())?.segredo || '';
  if (!email || !token) throw new Falha('Preencha o e-mail e o token para ver os projetos.');
  const lista = await Promise.all(sites.map(async (site) => {
    try {
      const projetos: { chave: string; nome: string }[] = [];
      let inicio = 0, ultima = false;
      while (!ultima && projetos.length < 300) {
        const u = new URL('/rest/api/3/project/search', `https://${site}`);
        u.searchParams.set('startAt', String(inicio));
        u.searchParams.set('maxResults', '50');
        u.searchParams.set('orderBy', 'name');
        const d = await chamarJira({ site, email, token, jql: '' }, u);
        for (const p of d.values ?? []) if (p?.key) projetos.push({ chave: String(p.key), nome: String(p.name ?? p.key) });
        inicio += (d.values ?? []).length;
        ultima = d.isLast !== false || !(d.values ?? []).length;
      }
      return { site, projetos };
    } catch (e) {
      return { site, erro: e instanceof Falha ? e.message : 'Não consegui falar com o Jira.' };
    }
  }));
  return { sites: lista };
}

/* ---------- IA (Gemini) ---------- */
// Cada pessoa usa a própria chave do Gemini (aistudio.google.com), guardada no "segredo" como os tokens.
// A IA só sugere: criar, editar ou excluir demanda volta como proposta e o app aplica quando a pessoa confirma.

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MODELO_IA = () => Deno.env.get('GEMINI_MODELO') || 'gemini-3.5-flash';
const STATUS_IA = ['backlog', 'fazer', 'fazendo', 'revisao', 'feito'];
const PRIO_IA = ['alta', 'media', 'baixa'];
const FERRAMENTAS = [
  {
    type: 'function', name: 'criar_demanda', description: 'Cria uma demanda (tarefa) no quadro.',
    parameters: {
      type: 'object',
      properties: {
        titulo: { type: 'string', description: 'O que precisa ser feito, curto.' },
        projeto: { type: 'string', description: 'id do projeto, um dos ids da lista de projetos.' },
        prazo: { type: 'string', description: 'Data e hora no formato ISO 8601 com fuso, ou vazio para sem prazo.' },
        prioridade: { type: 'string', enum: PRIO_IA },
        status: { type: 'string', enum: STATUS_IA },
        descricao: { type: 'string', description: 'Detalhes, se a pessoa deu.' },
      },
      required: ['titulo', 'projeto'],
    },
  },
  {
    type: 'function', name: 'editar_demanda', description: 'Muda campos de uma demanda que já existe. Mande só o que muda.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'O código da demanda, como FN-12.' },
        titulo: { type: 'string' },
        prazo: { type: 'string', description: 'ISO 8601 com fuso; texto vazio tira o prazo.' },
        prioridade: { type: 'string', enum: PRIO_IA },
        status: { type: 'string', enum: STATUS_IA },
        descricao: { type: 'string' },
      },
      required: ['id'],
    },
  },
  {
    type: 'function', name: 'excluir_demanda', description: 'Exclui uma demanda do quadro.',
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'O código da demanda.' } }, required: ['id'] },
  },
];
const INSTRUCAO = [
  'Você é o assistente do PanicBoard, um quadro de demandas pessoal. Responda em português do Brasil, curto e direto.',
  'Use só os dados do quadro que vêm na mensagem. Não invente demandas, códigos nem projetos.',
  'Para criar, editar ou excluir demandas, chame as funções; a pessoa confere e confirma antes de aplicar. Diga em uma frase o que vai propor.',
  'Use o id do projeto da lista. Se o projeto não estiver claro, pergunte antes de criar.',
  'Prazos relativos ("amanhã", "sexta") partem da data e hora de agora informadas, no fuso informado.',
].join(' ');

async function chamarGemini(chave: string, corpo: Record<string, unknown>) {
  const r = await fetch(GEMINI, {
    method: 'POST',
    headers: { 'x-goog-api-key': chave, 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20' },
    body: JSON.stringify({ model: MODELO_IA(), store: false, ...corpo }),
    signal: AbortSignal.timeout(60_000),
  });
  return await respostaGemini(r) as { steps?: Record<string, unknown>[]; output_text?: string };
}

/** só confere a chave (lista de modelos), sem gerar resposta: não depende de o modelo estar lento ou sobrecarregado */
async function validarChaveGemini(chave: string) {
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
    headers: { 'x-goog-api-key': chave },
    signal: AbortSignal.timeout(20_000),
  });
  await respostaGemini(r);
}

async function respostaGemini(r: Response) {
  const d = await r.json().catch(() => ({}));
  if (r.status === 429) throw new Falha('A IA atingiu o limite de uso da sua chave do Gemini. Espere um pouco e tente de novo.', 429);
  if (r.status === 401 || r.status === 403 || (r.status === 400 && /api.?key/i.test(JSON.stringify(d)))) {
    throw new Falha('O Google recusou a chave do Gemini. Confira a chave em Integrações.', 400);
  }
  if (!r.ok) {
    console.error('gemini', r.status, JSON.stringify(d).slice(0, 500));
    throw new Falha(`O Gemini respondeu ${r.status}. Tente de novo em alguns minutos.`, 502);
  }
  return d;
}

/** o texto da resposta: os passos de texto do modelo (o formato de cada passo pode variar; pega o que for texto) */
function textoDaResposta(d: { steps?: Record<string, unknown>[]; output_text?: string }) {
  if (typeof d.output_text === 'string' && d.output_text.trim()) return d.output_text.trim();
  const partes: string[] = [];
  for (const p of d.steps ?? []) {
    if (['function_call', 'thought', 'user_input', 'function_result'].includes(String(p.type))) continue;
    if (typeof p.text === 'string') partes.push(p.text);
    if (typeof p.content === 'string') partes.push(p.content);
    if (Array.isArray(p.content)) for (const c of p.content) if (c && typeof c.text === 'string') partes.push(c.text);
  }
  return partes.join('\n').trim();
}

async function salvarIa(db: SupabaseClient, uid: string, chave: string) {
  if (!chave || chave.length > 500 || /\s/.test(chave)) throw new Falha('Cole a chave de API do Gemini.');
  await validarChaveGemini(chave);
  const { error: e1 } = await db.from('integracoes').delete().eq('user_id', uid).eq('tipo', 'ia');
  if (e1) throw e1;
  const { data, error } = await db.from('integracoes')
    .insert({ user_id: uid, tipo: 'ia', nome: 'Gemini', config: { modelo: MODELO_IA() }, segredo: chave })
    .select('id, tipo, nome, config, criado');
  if (error) throw error;
  return { integracoes: data };
}

async function ia(db: SupabaseClient, uid: string, c: Record<string, unknown>) {
  const [linha] = await minhas(db, uid, 'ia');
  if (!linha) throw new Falha('Conecte a IA em Integrações, com a sua chave do Gemini.');
  const contexto = String(c.contexto ?? '').slice(0, 40_000);
  const mensagens = (Array.isArray(c.mensagens) ? c.mensagens : []).slice(-12)
    .map((m) => ({ quem: m?.quem === 'ia' ? 'Assistente' : 'Pessoa', texto: String(m?.texto ?? '').slice(0, 2000) }))
    .filter((m) => m.texto.trim());
  if (!mensagens.length || mensagens.at(-1)!.quem !== 'Pessoa') throw new Falha('Escreva o que você precisa.');
  const conversa = mensagens.map((m) => `${m.quem}: ${m.texto}`).join('\n');
  const d = await chamarGemini(linha.segredo, {
    system_instruction: INSTRUCAO,
    input: [{ type: 'user_input', content: `${contexto}\n\nConversa (a última mensagem é o pedido de agora):\n${conversa}` }],
    tools: FERRAMENTAS,
  });
  const nomes = new Set(FERRAMENTAS.map((f) => f.name));
  const acoes = (d.steps ?? [])
    .filter((p) => p.type === 'function_call' && nomes.has(String(p.name)))
    .map((p) => ({ nome: String(p.name), args: (p.arguments && typeof p.arguments === 'object' ? p.arguments : {}) as Record<string, unknown> }))
    .slice(0, 20);
  return { texto: textoDaResposta(d), acoes };
}

async function jira(db: SupabaseClient, uid: string) {
  const lotes = await Promise.all((await minhas(db, uid, 'jira')).map(async (l) => {
    try {
      return { id: l.id, site: l.config.site, tarefas: await tarefasDoJira({ site: l.config.site, email: l.config.email, token: l.segredo, jql: l.config.jql || JQL_PADRAO }) };
    } catch (e) {
      if (!(e instanceof Falha)) console.error(e);
      return { id: l.id, site: l.config.site, erro: e instanceof Falha ? e.message : 'Não consegui falar com o Jira.' };
    }
  }));
  return { lotes };
}

/** de/ate: a janela que a tela mostra (no máximo 62 dias); sem eles, de ontem a daqui a 16 dias */
async function agenda(db: SupabaseClient, uid: string, c: Record<string, unknown>) {
  const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  let de = Date.now() - 24 * 3600e3, ate = de + 17 * 24 * 3600e3;
  if (ok(c.de) && ok(c.ate) && (c.ate as number) > (c.de as number)) { de = c.de as number; ate = Math.min(c.ate as number, de + 62 * 24 * 3600e3); }
  const agendas = await Promise.all((await minhas(db, uid, 'agenda')).map(async (l) => {
    try {
      if (l.config.fonte === 'google') return { id: l.id, google: (await eventosGoogle(await acessoGoogle(l.segredo), de, ate)).itens };
      return { id: l.id, ics: await lerIcs(l.segredo) };
    } catch (e) {
      if (!(e instanceof Falha)) console.error(e);
      return { id: l.id, erro: e instanceof Falha ? e.message : 'Não consegui abrir a agenda.' };
    }
  }));
  return { agendas };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data, error } = await db.auth.getUser(jwt);
    if (error || !data.user) return json({ erro: 'Entre na sua conta de novo.' }, 401);
    const corpo = await req.json().catch(() => ({}));
    switch (corpo.acao) {
      case 'salvar': return json(await salvar(db, data.user.id, corpo));
      case 'jira': return json(await jira(db, data.user.id));
      case 'jira-projetos': return json(await jiraProjetos(db, data.user.id, corpo));
      case 'ia': return json(await ia(db, data.user.id, corpo));
      case 'agenda': return json(await agenda(db, data.user.id, corpo));
      case 'google-inicio': return json(await googleInicio(data.user.id, String(corpo.volta ?? '')));
      case 'google-concluir': return json(await googleConcluir(db, data.user.id, corpo));
      default: throw new Falha('Ação desconhecida.');
    }
  } catch (e) {
    if (e instanceof Falha) return json({ erro: e.message }, e.status);
    console.error(e);
    return json({ erro: 'Algo deu errado na integração. Tente de novo.' }, 500);
  }
});
