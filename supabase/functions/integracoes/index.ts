// Ponte entre o PanicBoard e os serviços de fora: Jira Cloud e agendas pelo link iCal.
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
const CAMPOS = 'summary,status,priority,duedate,description,project';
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

/* ---------- ações ---------- */

interface Linha { id: string; tipo: 'jira' | 'agenda'; nome: string; config: Record<string, string>; segredo: string }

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
async function salvarJira(db: SupabaseClient, uid: string, s: (k: string) => string) {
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
  const novos = sites.filter((x) => !ja.some((l) => l.config.site === x));
  if (!novos.length) throw new Falha(sites.length === 1 ? 'Esse Jira já está conectado.' : 'Esses Jiras já estão conectados.');
  // testa todos antes de guardar qualquer um
  const linhas = await Promise.all(novos.map(async (site) => {
    const j: Jira = { site, email, token, jql };
    try {
      const eu = await chamarJira(j, '/rest/api/3/myself');
      await tarefasDoJira(j, 1); // a busca também precisa funcionar
      return { user_id: uid, tipo: 'jira' as const, nome: site, config: { site, email, jql, quem: String(eu.displayName ?? email) }, segredo: token };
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
  if (c.tipo === 'jira') return salvarJira(db, uid, s);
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

async function agenda(db: SupabaseClient, uid: string) {
  const agendas = await Promise.all((await minhas(db, uid, 'agenda')).map(async (l) => {
    try {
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
      case 'agenda': return json(await agenda(db, data.user.id));
      default: throw new Falha('Ação desconhecida.');
    }
  } catch (e) {
    if (e instanceof Falha) return json({ erro: e.message }, e.status);
    console.error(e);
    return json({ erro: 'Algo deu errado na integração. Tente de novo.' }, 500);
  }
});
