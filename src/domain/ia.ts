// Assistente de IA: o que vai para o modelo (o quadro em texto) e como as propostas dele viram mudanças.
// A IA só propõe; nada muda sem a pessoa aplicar, e tudo passa pelas mesmas ações da tela.
import { criarItem, excluirItem, mudarCampo, type Campo } from './acoes';
import { PRIO, STATUS } from './motor';
import { ativos, proj } from './projetos';
import { fmtCurta } from './tempo';
import type { Estado, Prioridade, Status } from './tipos';

export interface AcaoIa { nome: string; args: Record<string, unknown> }

const MAX_FEITAS = 30;
const MAX_ITENS = 400;

const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const ehStatus = (v: string): v is Status => v in STATUS;
const ehPrio = (v: string): v is Prioridade => v in PRIO;

/** o quadro em texto: projetos ativos, demandas pendentes e as últimas feitas */
export function contextoDoQuadro(S: Estado, t: number, fuso: string): string {
  const lista = ativos(S.projetos);
  const ids = new Set(lista.map((p) => p.id));
  const doQuadro = S.itens.filter((i) => ids.has(i.projeto));
  const feitas = doQuadro.filter((i) => i.status === 'feito').sort((a, b) => b.atualizado.localeCompare(a.atualizado)).slice(0, MAX_FEITAS);
  const itens = [...doQuadro.filter((i) => i.status !== 'feito'), ...feitas].slice(0, MAX_ITENS);
  const linha = (i: (typeof itens)[number]) => [
    i.id, i.projeto, i.status, i.prioridade, i.prazo ?? 'sem prazo', i.origem ? 'Jira' : 'manual', i.titulo.replace(/\s+/g, ' ').slice(0, 160),
  ].join(' | ');
  return [
    `Agora: ${new Date(t).toISOString()} (fuso da pessoa: ${fuso})`,
    'Projetos (id | nome | sigla):',
    ...lista.map((p) => `${p.id} | ${p.nome} | ${p.sigla}`),
    `Status possíveis: ${Object.keys(STATUS).join(', ')}. Prioridades: ${Object.keys(PRIO).join(', ')}.`,
    'Demandas (código | projeto | status | prioridade | prazo | origem | título):',
    ...itens.map(linha),
  ].join('\n');
}

function prazoIso(v: string): string | null | undefined {
  if (!v) return null;
  const n = Date.parse(v);
  return Number.isNaN(n) ? undefined : new Date(n).toISOString();
}

/** prazo para mudarCampo: ISO, '' para tirar, undefined (inválido) para não mexer */
const prazoTexto = (p: string | null | undefined) => (p === undefined ? undefined : p ?? '');

/** a proposta em uma frase, para a pessoa conferir antes de aplicar; com erro quando não dá para aplicar */
export function descreverAcaoIa(S: Estado, a: AcaoIa): { texto: string; erro?: string } {
  const g = a.args;
  const item = S.itens.find((i) => i.id === texto(g.id));
  if (a.nome === 'criar_demanda') {
    const p = ativos(S.projetos).find((x) => x.id === texto(g.projeto));
    const prazo = prazoIso(texto(g.prazo));
    const partes = [`Criar “${texto(g.titulo)}”`, p ? `em ${p.curto}` : ''];
    if (prazo) partes.push(`até ${fmtCurta.format(Date.parse(prazo))}`);
    if (!texto(g.titulo)) return { texto: 'Criar uma demanda', erro: 'Sem título.' };
    if (!p) return { texto: partes.join(' '), erro: 'Projeto não encontrado.' };
    return { texto: partes.filter(Boolean).join(' ') };
  }
  if (!item) return { texto: `${a.nome === 'excluir_demanda' ? 'Excluir' : 'Editar'} ${texto(g.id) || 'demanda'}`, erro: 'Essa demanda não existe.' };
  if (a.nome === 'excluir_demanda') return { texto: `Excluir ${item.id} “${item.titulo}”` };
  if (a.nome === 'editar_demanda') {
    const mud: string[] = [];
    if (texto(g.titulo)) mud.push(`título “${texto(g.titulo)}”`);
    if (ehStatus(texto(g.status))) mud.push(`status ${STATUS[texto(g.status) as Status]}`);
    if (ehPrio(texto(g.prioridade))) mud.push(`prioridade ${PRIO[texto(g.prioridade) as Prioridade]}`);
    if (typeof g.prazo === 'string') { const p = prazoIso(texto(g.prazo)); mud.push(p ? `prazo ${fmtCurta.format(Date.parse(p))}` : p === null ? 'sem prazo' : 'prazo inválido'); }
    if (typeof g.descricao === 'string') mud.push('detalhes');
    return mud.length ? { texto: `${item.id}: ${mud.join(', ')}` } : { texto: `Editar ${item.id}`, erro: 'Nada para mudar.' };
  }
  return { texto: a.nome, erro: 'Ação desconhecida.' };
}

/**
 * Aplica uma proposta da IA. Devolve o estado novo e o código da demanda, ou o erro (o estado fica como estava).
 * Em demanda do Jira, título e descrição não mudam aqui (vêm do Jira).
 */
export function aplicarAcaoIa(S: Estado, a: AcaoIa, t: number): { estado: Estado; id: string } | { erro: string } {
  const { erro } = descreverAcaoIa(S, a);
  if (erro) return { erro };
  const g = a.args;
  if (a.nome === 'criar_demanda') {
    const status = texto(g.status), prio = texto(g.prioridade);
    const [estado, item] = criarItem(S, {
      projeto: proj(S.projetos, texto(g.projeto)).id, titulo: texto(g.titulo).slice(0, 300),
      status: ehStatus(status) ? status : 'fazer', prioridade: ehPrio(prio) ? prio : 'media',
      prazo: prazoIso(texto(g.prazo)) ?? null, descricao: texto(g.descricao), checklist: [],
    }, t, 'Criada pela IA');
    return { estado, id: item.id };
  }
  const id = texto(g.id);
  if (a.nome === 'excluir_demanda') {
    const r = excluirItem(S, id);
    return r ? { estado: r[0], id } : { erro: 'Essa demanda não existe.' };
  }
  const jira = !!S.itens.find((i) => i.id === id)?.origem;
  let estado = S;
  const campos: [Campo, string | undefined][] = [
    ['titulo', jira ? undefined : texto(g.titulo) || undefined],
    ['status', ehStatus(texto(g.status)) ? texto(g.status) : undefined],
    ['prioridade', ehPrio(texto(g.prioridade)) ? texto(g.prioridade) : undefined],
    ['prazo', typeof g.prazo === 'string' ? prazoTexto(prazoIso(texto(g.prazo))) : undefined],
    ['descricao', !jira && typeof g.descricao === 'string' ? g.descricao : undefined],
  ];
  for (const [c, v] of campos) if (v !== undefined) estado = mudarCampo(estado, id, c, v, t);
  return { estado, id };
}
