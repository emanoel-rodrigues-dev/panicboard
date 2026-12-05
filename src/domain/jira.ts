// Tarefas do Jira no quadro. Só leitura: o que muda no PanicBoard nunca volta para o Jira.
import { PRIO, STATUS } from './motor';
import { CORES, curtoDe, limparSigla } from './projetos';
import { fmtCurta } from './tempo';
import type { CamposJira, Estado, InfoJira, Item, Prioridade, Projeto, Status } from './tipos';

/** a tarefa como a busca do Jira devolve, só com os campos que o PanicBoard pede */
export interface TarefaJira {
  key: string;
  fields: {
    summary?: string | null;
    status?: { name?: string; statusCategory?: { key?: string } } | null;
    priority?: { name?: string } | null;
    duedate?: string | null;
    description?: unknown;
    project?: { key?: string; name?: string } | null;
    issuetype?: { name?: string } | null;
    assignee?: { displayName?: string } | null;
    reporter?: { displayName?: string } | null;
    labels?: string[] | null;
    created?: string | null;
    updated?: string | null;
    parent?: { key?: string; fields?: { summary?: string } } | null;
  };
}

/** as tarefas de um Jira (uma conexão) */
export interface LoteJira { site: string; tarefas: TarefaJira[] }

export interface ResultadoJira { estado: Estado; novas: string[]; atualizadas: string[] }

const CAMPOS = ['titulo', 'status', 'prioridade', 'prazo', 'descricao'] as const;

type NoAdf = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: unknown[] };

function textoDoNo(no: unknown): string {
  if (!no || typeof no !== 'object') return '';
  const n = no as NoAdf;
  const filhos = () => (n.content ?? []).map(textoDoNo).join('');
  const lista = (marca: (k: number) => string) => `${(n.content ?? []).map((item, k) => `${marca(k)}${textoDoNo(item).trim()}`).join('\n')}\n\n`;
  switch (n.type) {
    case 'text': return n.text ?? '';
    case 'hardBreak': return '\n';
    case 'mention': case 'emoji': case 'status': return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
    case 'inlineCard': case 'blockCard': return String(n.attrs?.url ?? '');
    case 'bulletList': return lista(() => '- ');
    case 'orderedList': return lista((k) => `${k + 1}. `);
    case 'rule': return '---\n\n';
    case 'paragraph': case 'heading': case 'codeBlock': case 'blockquote': case 'panel': case 'table': case 'tableRow': return `${filhos()}\n\n`;
    case 'tableCell': case 'tableHeader': return `${filhos().trim()} | `;
    default: return filhos();
  }
}

/** descrição do Jira (Atlassian Document Format) em texto simples */
export function textoDoAdf(adf: unknown): string {
  if (typeof adf === 'string') return adf.trim();
  return textoDoNo(adf).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Pela categoria do status (a mesma em qualquer Jira); revisão e backlog só dá para saber pelo nome.
 * Backlog vale em qualquer categoria: há Jiras em que o status "Backlog" está na categoria "em andamento".
 */
export function statusDoJira(nome = '', categoria = ''): Status {
  if (categoria === 'done') return 'feito';
  if (/backlog/i.test(nome)) return 'backlog';
  if (categoria === 'indeterminate') return /review|revis|an[aá]lis|qa\b|homolog|test|valida/i.test(nome) ? 'revisao' : 'fazendo';
  return 'fazer';
}

export function prioridadeDoJira(nome = ''): Prioridade {
  if (/highest|high|alt|cr[ií]tic|blocker|urgent/i.test(nome)) return 'alta';
  if (/lowest|low|baix|minor|trivial/i.test(nome)) return 'baixa';
  return 'media';
}

/** o Jira guarda só o dia do prazo: vira às 18 h daquele dia, como os prazos sugeridos no PanicBoard */
export function prazoDoJira(dia?: string | null): string | null {
  const m = dia?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 18).toISOString() : null;
}

export function camposDoJira(t: TarefaJira): CamposJira {
  const f = t.fields;
  return {
    titulo: (f.summary ?? '').trim().slice(0, 300) || t.key,
    status: statusDoJira(f.status?.name, f.status?.statusCategory?.key),
    prioridade: prioridadeDoJira(f.priority?.name),
    prazo: prazoDoJira(f.duedate),
    descricao: textoDoAdf(f.description),
  };
}

const dataOuNulo = (v?: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** o que o Jira mostra da tarefa e o PanicBoard só exibe */
export function infoDoJira(t: TarefaJira): InfoJira {
  const f = t.fields;
  return {
    status: f.status?.name ?? '',
    tipo: f.issuetype?.name ?? '',
    responsavel: f.assignee?.displayName ?? null,
    relator: f.reporter?.displayName ?? null,
    etiquetas: Array.isArray(f.labels) ? f.labels.filter((x) => typeof x === 'string') : [],
    pai: f.parent?.key ? { chave: f.parent.key, titulo: f.parent.fields?.summary ?? '' } : null,
    criado: dataOuNulo(f.created),
    atualizado: dataOuNulo(f.updated),
  };
}

export const urlDoJira = (site: string, chave: string) => `https://${site}/browse/${encodeURIComponent(chave)}`;
export const marcaJira = (site: string, chave: string) => `${site}/${chave}`;

const idDoProjeto = (chaveProjeto: string) => `jira-${chaveProjeto.toLowerCase()}`;

/** sigla livre a partir da chave do projeto no Jira (o PanicBoard aceita até 3 letras ou números) */
function siglaLivre(projetos: Projeto[], chaveProjeto: string): string {
  const base = limparSigla(chaveProjeto) || 'J';
  const usadas = new Set(projetos.map((p) => p.sigla));
  const opcoes = [base, `${base.slice(0, 2)}J`, ...'23456789'.split('').map((n) => `${base.slice(0, 2)}${n}`)];
  return opcoes.find((s) => !usadas.has(s)) ?? base;
}

const chaveDoProjeto = (chaveTarefa: string) => chaveTarefa.slice(0, Math.max(0, chaveTarefa.lastIndexOf('-')));
const simples = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** um projeto do PanicBoard que já é o mesmo do Jira: mesmo nome, sigla igual à chave, ou o primeiro nome do Jira igual ao nome */
function projetoParecido(S: Estado, nome: string, chave: string): Projeto | undefined {
  const n = simples(nome), k = simples(chave), primeiro = simples(nome.trim().split(/\s+/)[0] ?? '');
  return S.projetos.filter((p) => !p.arquivado && !p.id.startsWith('jira-')).find((p) => {
    const nomes = [simples(p.nome), simples(p.curto)];
    return nomes.includes(n) || simples(p.sigla) === k || nomes.includes(k) || (primeiro.length >= 3 && nomes.includes(primeiro));
  });
}

/**
 * O projeto que recebe as tarefas de um projeto do Jira. Antes de criar um, usa (nesta ordem) o projeto que já recebeu
 * tarefas desse projeto do Jira (inclusive depois de juntado em outro) ou um projeto com o mesmo nome.
 * Criado na primeira vez, depois a pessoa edita nome e cor à vontade.
 */
function garantirProjeto(S: Estado, site: string, t: TarefaJira): [Estado, string] {
  const chave = t.fields.project?.key || chaveDoProjeto(t.key) || 'JIRA';
  const id = idDoProjeto(chave);
  if (S.projetos.some((p) => p.id === id)) return [S, id];
  const ativo = (pid: string) => S.projetos.some((p) => p.id === pid && !p.arquivado);
  const irma = S.itens.find((i) => i.origem?.site === site && chaveDoProjeto(i.origem.chave) === chave && ativo(i.projeto));
  if (irma) return [S, irma.projeto];
  const nome = (t.fields.project?.name ?? '').trim().slice(0, 120) || chave;
  const parecido = projetoParecido(S, nome, chave);
  if (parecido) return [S, parecido.id];
  const c = CORES[S.projetos.length % CORES.length];
  const p: Projeto = { id, sigla: siglaLivre(S.projetos, chave), nome, curto: curtoDe(nome).slice(0, 60), cor: c.cor, tinta: c.tinta };
  return [{ ...S, projetos: [...S.projetos, p] }, id];
}

/** a chave do Jira vira o código da demanda; se já houver uma demanda com esse código, ganha um sufixo */
function idLivre(itens: Item[], chave: string): string {
  if (!itens.some((i) => i.id === chave)) return chave;
  let n = 1;
  while (itens.some((i) => i.id === `${chave}-J${n === 1 ? '' : n}`)) n++;
  return `${chave}-J${n === 1 ? '' : n}`;
}

function textoDaMudanca(c: (typeof CAMPOS)[number], v: CamposJira): string {
  switch (c) {
    case 'status': return `Jira: movida para ${STATUS[v.status]}`;
    case 'prioridade': return `Jira: prioridade ${PRIO[v.prioridade]}`;
    case 'prazo': return v.prazo ? `Jira: prazo para ${fmtCurta.format(Date.parse(v.prazo))}` : 'Jira: prazo removido';
    case 'titulo': return 'Jira: título editado';
    case 'descricao': return 'Jira: detalhes editados';
  }
}

/**
 * Junta as tarefas do Jira ao quadro. Tarefa nova vira demanda (e o projeto dela, se ainda não existir).
 * Na que já existe, um campo só muda se mudou no Jira desde a última sincronização:
 * o que foi alterado aqui e o Jira não mexeu continua como está. Tarefa excluída aqui não volta.
 */
export function sincronizarJira(S: Estado, lotes: LoteJira[], t: number): ResultadoJira {
  const em = new Date(t).toISOString();
  const fora = new Set(S.jiraFora ?? []);
  const novas: string[] = [], atualizadas: string[] = [];
  let estado = S;
  for (const { site, tarefas } of lotes) {
    for (const tarefa of tarefas) {
      if (!tarefa?.key || fora.has(marcaJira(site, tarefa.key))) continue;
      const jira = camposDoJira(tarefa);
      const atual = estado.itens.find((i) => i.origem?.site === site && i.origem.chave === tarefa.key);
      if (!atual) {
        const [S2, projeto] = garantirProjeto(estado, site, tarefa);
        const item: Item = {
          ...jira, id: idLivre(S2.itens, tarefa.key), projeto, checklist: [], criado: em, atualizado: em,
          historico: [{ em, texto: `Veio do Jira (${tarefa.key})` }],
          origem: { tipo: 'jira', site, chave: tarefa.key, base: jira, info: infoDoJira(tarefa) },
        };
        estado = { ...S2, itens: [...S2.itens, item] };
        novas.push(item.id);
        continue;
      }
      const base = atual.origem!.base;
      const info = infoDoJira(tarefa);
      const mudou = CAMPOS.filter((c) => jira[c] !== base[c] && jira[c] !== atual[c]);
      const baseMudou = CAMPOS.some((c) => jira[c] !== base[c]);
      const infoMudou = JSON.stringify(info) !== JSON.stringify(atual.origem!.info);
      if (!mudou.length && !baseMudou && !infoMudou) continue;
      const novo: Item = { ...atual, origem: { ...atual.origem!, base: jira, info } };
      for (const c of mudou) Object.assign(novo, { [c]: jira[c] });
      if (mudou.length) {
        novo.atualizado = em;
        novo.historico = [...atual.historico, ...mudou.map((c) => ({ em, texto: textoDaMudanca(c, jira) }))];
        atualizadas.push(atual.id);
      }
      estado = { ...estado, itens: estado.itens.map((i) => (i.id === atual.id ? novo : i)) };
    }
  }
  return { estado, novas, atualizadas };
}
