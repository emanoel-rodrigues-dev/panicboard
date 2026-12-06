import { describe, expect, it } from 'vitest';
import { excluirItem, juntarProjetos, mudarCampo } from './acoes';
import { camposDoJira, infoDoJira, prazoDoJira, prioridadeDoJira, sincronizarJira, statusDoJira, textoDoAdf, type TarefaJira } from './jira';
import { criarProjeto } from './projetos';
import { montarExemplo } from './seed';
import { H } from './tempo';

const T = Date.parse('2026-11-16T15:00:00Z');
const SITE = 'empresa.atlassian.net';

function tarefa(key: string, f: Partial<TarefaJira['fields']> = {}): TarefaJira {
  return {
    key,
    fields: {
      summary: `Tarefa ${key}`,
      status: { name: 'To Do', statusCategory: { key: 'new' } },
      priority: { name: 'Medium' },
      duedate: null,
      description: null,
      project: { key: key.split('-')[0], name: 'Portal do Cliente' },
      ...f,
    },
  };
}
const sync = (S = montarExemplo(T), tarefas: TarefaJira[] = [tarefa('PORTAL-7')], t = T) => sincronizarJira(S, [{ site: SITE, tarefas }], t);

describe('campos do Jira', () => {
  it('status pela categoria; revisão e backlog pelo nome', () => {
    expect(statusDoJira('Done', 'done')).toBe('feito');
    expect(statusDoJira('In Progress', 'indeterminate')).toBe('fazendo');
    expect(statusDoJira('Code Review', 'indeterminate')).toBe('revisao');
    expect(statusDoJira('Em homologação', 'indeterminate')).toBe('revisao');
    expect(statusDoJira('Em análise', 'indeterminate')).toBe('revisao');
    expect(statusDoJira('Backlog', 'new')).toBe('backlog');
    expect(statusDoJira('BACKLOG', 'indeterminate')).toBe('backlog');
    expect(statusDoJira('A fazer', 'new')).toBe('fazer');
  });

  it('prioridade', () => {
    expect(prioridadeDoJira('Highest')).toBe('alta');
    expect(prioridadeDoJira('High')).toBe('alta');
    expect(prioridadeDoJira('Medium')).toBe('media');
    expect(prioridadeDoJira('Low')).toBe('baixa');
    expect(prioridadeDoJira('Lowest')).toBe('baixa');
    expect(prioridadeDoJira(undefined)).toBe('media');
  });

  it('o dia do prazo vira 18 h daquele dia; sem prazo, null', () => {
    const p = new Date(prazoDoJira('2026-12-10')!);
    expect([p.getFullYear(), p.getMonth(), p.getDate(), p.getHours()]).toEqual([2026, 11, 10, 18]);
    expect(prazoDoJira(null)).toBeNull();
  });

  it('descrição em ADF vira texto, com listas e quebras', () => {
    const adf = {
      type: 'doc', version: 1, content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Corrigir o ' }, { type: 'text', text: 'login', marks: [{ type: 'strong' }] }, { type: 'hardBreak' }, { type: 'text', text: 'no Safari' }] },
        { type: 'bulletList', content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abrir' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://x.atlassian.net/browse/A-1' } }] }] },
        ] },
      ],
    };
    expect(textoDoAdf(adf)).toBe('Corrigir o login\nno Safari\n\n- abrir\n- https://x.atlassian.net/browse/A-1');
    expect(textoDoAdf(null)).toBe('');
  });

  it('sem título, usa a chave', () => {
    expect(camposDoJira(tarefa('A-1', { summary: '  ' })).titulo).toBe('A-1');
  });
});

describe('sincronizar com o Jira', () => {
  it('tarefa nova vira demanda com a chave do Jira, num projeto criado para o projeto do Jira', () => {
    const { estado, novas } = sync();
    expect(novas).toEqual(['PORTAL-7']);
    const i = estado.itens.find((x) => x.id === 'PORTAL-7')!;
    expect(i).toMatchObject({ titulo: 'Tarefa PORTAL-7', status: 'fazer', prioridade: 'media', origem: { tipo: 'jira', site: SITE, chave: 'PORTAL-7' } });
    const p = estado.projetos.find((x) => x.id === i.projeto)!;
    expect(p).toMatchObject({ id: 'jira-portal', nome: 'Portal do Cliente', sigla: 'POR' });
  });

  it('várias tarefas do mesmo projeto do Jira caem no mesmo projeto', () => {
    const { estado } = sync(undefined, [tarefa('PORTAL-7'), tarefa('PORTAL-8')]);
    expect(estado.projetos.filter((p) => p.id === 'jira-portal')).toHaveLength(1);
    expect(estado.itens.filter((i) => i.projeto === 'jira-portal')).toHaveLength(2);
  });

  it('sigla já usada por outro projeto ganha outra', () => {
    const S = criarProjeto(montarExemplo(T), { nome: 'Portaria', curto: '', sigla: 'POR', cor: '#61b771' })![0];
    const { estado } = sync(S);
    expect(estado.projetos.find((p) => p.id === 'jira-portal')!.sigla).toBe('POJ');
  });

  it('código já usado por uma demanda daqui: a do Jira ganha sufixo', () => {
    const { estado } = sync(undefined, [tarefa('PF-14', { project: { key: 'PF', name: 'Outro' } })]);
    expect(estado.itens.filter((i) => i.id.startsWith('PF-14'))).toHaveLength(2);
    expect(estado.itens.find((i) => i.origem?.chave === 'PF-14')!.id).toBe('PF-14-J');
  });

  it('sem mudança no Jira, nada muda (nem a data de atualização)', () => {
    const { estado } = sync();
    const de = sync(estado, [tarefa('PORTAL-7')], T + H);
    expect(de.estado).toBe(estado);
    expect(de.atualizadas).toEqual([]);
  });

  it('o que mudou no Jira vem para cá e entra no histórico', () => {
    const { estado } = sync();
    const r = sync(estado, [tarefa('PORTAL-7', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' } })], T + H);
    const i = r.estado.itens.find((x) => x.id === 'PORTAL-7')!;
    expect(i.status).toBe('fazendo');
    expect(i.prioridade).toBe('alta');
    expect(r.atualizadas).toEqual(['PORTAL-7']);
    expect(i.historico.map((h) => h.texto)).toContain('Jira: movida para Fazendo');
  });

  it('o que foi mudado aqui fica, se o Jira não mexeu naquele campo', () => {
    const S1 = sync().estado;
    const S2 = mudarCampo(S1, 'PORTAL-7', 'status', 'revisao', T);
    const r = sync(S2, [tarefa('PORTAL-7', { summary: 'Título novo no Jira' })], T + H);
    const i = r.estado.itens.find((x) => x.id === 'PORTAL-7')!;
    expect(i.status).toBe('revisao');
    expect(i.titulo).toBe('Título novo no Jira');
  });

  it('se o Jira mudar o mesmo campo depois, vale o do Jira', () => {
    const S2 = mudarCampo(sync().estado, 'PORTAL-7', 'status', 'revisao', T);
    const r = sync(S2, [tarefa('PORTAL-7', { status: { name: 'Done', statusCategory: { key: 'done' } } })], T + H);
    expect(r.estado.itens.find((x) => x.id === 'PORTAL-7')!.status).toBe('feito');
  });

  it('o Jira chegou no mesmo valor daqui: a base muda (e o estado também), sem entrar no histórico', () => {
    const S2 = mudarCampo(sync().estado, 'PORTAL-7', 'status', 'feito', T);
    const r = sync(S2, [tarefa('PORTAL-7', { status: { name: 'Done', statusCategory: { key: 'done' } } })], T + H);
    expect(r.estado).not.toBe(S2);
    expect(r.atualizadas).toEqual([]);
    expect(r.estado.itens.find((x) => x.id === 'PORTAL-7')!.origem!.base.status).toBe('feito');
    // depois disso, mudar aqui não é desfeito pela próxima leitura
    const S4 = mudarCampo(r.estado, 'PORTAL-7', 'status', 'revisao', T + 2 * H);
    expect(sync(S4, [tarefa('PORTAL-7', { status: { name: 'Done', statusCategory: { key: 'done' } } })], T + 3 * H).estado.itens.find((x) => x.id === 'PORTAL-7')!.status).toBe('revisao');
  });

  it('demanda do Jira movida de projeto aqui continua sendo a mesma tarefa', () => {
    const S1 = sync().estado;
    const S2 = { ...S1, itens: S1.itens.map((i) => (i.id === 'PORTAL-7' ? { ...i, id: 'PF-30', projeto: 'folha' } : i)) };
    const r = sync(S2, [tarefa('PORTAL-7', { summary: 'Renomeada' })], T + H);
    expect(r.novas).toEqual([]);
    expect(r.estado.itens.find((x) => x.id === 'PF-30')).toMatchObject({ projeto: 'folha', titulo: 'Renomeada' });
  });

  it('excluída aqui não volta na próxima sincronização; desfazer a exclusão libera de novo', () => {
    const [S2, desfazer] = excluirItem(sync().estado, 'PORTAL-7')!;
    expect(sync(S2).novas).toEqual([]);
    const S3 = desfazer(S2);
    expect(S3.itens.some((i) => i.id === 'PORTAL-7')).toBe(true);
    expect(S3.jiraFora).toEqual([]);
  });

  it('excluir uma demanda daqui não marca nada do Jira', () => {
    const [S2] = excluirItem(montarExemplo(T), 'PF-14')!;
    expect(S2.jiraFora).toBeUndefined();
  });
});

describe('o que o Jira mostra da tarefa', () => {
  it('status, tipo, pessoas, pai, etiquetas e datas', () => {
    const info = infoDoJira(tarefa('PORTAL-7', {
      status: { name: 'Em andamento', statusCategory: { key: 'indeterminate' } }, issuetype: { name: 'Bug' },
      assignee: { displayName: 'Ana' }, reporter: null, labels: ['urgente'], created: '2026-11-10T12:00:00.000-0300',
      parent: { key: 'PORTAL-1', fields: { summary: 'Épico do portal' } },
    }));
    expect(info).toEqual({
      status: 'Em andamento', tipo: 'Bug', responsavel: 'Ana', relator: null, etiquetas: ['urgente'],
      pai: { chave: 'PORTAL-1', titulo: 'Épico do portal' }, criado: '2026-11-10T15:00:00.000Z', atualizado: null,
    });
  });

  it('vem junto na sincronização e é atualizado sem entrar no histórico', () => {
    const { estado } = sync();
    expect(estado.itens.find((i) => i.id === 'PORTAL-7')!.origem!.info!.status).toBe('To Do');
    const { estado: S2, atualizadas } = sync(estado, [tarefa('PORTAL-7', { assignee: { displayName: 'Bia' } })], T + H);
    const i = S2.itens.find((x) => x.id === 'PORTAL-7')!;
    expect(i.origem!.info!.responsavel).toBe('Bia');
    expect(atualizadas).toEqual([]);
    expect(i.historico).toHaveLength(1);
  });

  it('as minhas notas continuam depois de sincronizar de novo', () => {
    const { estado } = sync();
    const comNotas = { ...estado, itens: estado.itens.map((x) => (x.id === 'PORTAL-7' ? { ...x, origem: { ...x.origem!, notas: 'falar com a Ana' } } : x)) };
    const { estado: S2 } = sync(comNotas, [tarefa('PORTAL-7', { summary: 'Outro título', assignee: { displayName: 'Bia' } })], T + H);
    expect(S2.itens.find((x) => x.id === 'PORTAL-7')!.origem!.notas).toBe('falar com a Ana');
  });
});

describe('projetos do Jira sem repetir', () => {
  const comProjeto = (nome: string, curto = '', sigla = 'LG') => criarProjeto(montarExemplo(T), { nome, curto, sigla, cor: '#61b771' })![0];

  it('projeto daqui com o mesmo nome (sem maiúsculas nem acentos) recebe as tarefas', () => {
    const S = comProjeto('BITGOV', '', 'BG');
    const { estado } = sync(S, [tarefa('BG-1', { project: { key: 'BG', name: 'bitgov' } })]);
    expect(estado.projetos.some((p) => p.id.startsWith('jira-'))).toBe(false);
    expect(estado.itens.find((i) => i.id === 'BG-1')!.projeto).toBe('bitgov');
  });

  it('o primeiro nome do projeto do Jira igual ao nome daqui também vale', () => {
    const S = comProjeto('LUGA');
    const { estado } = sync(S, [tarefa('LE-1', { project: { key: 'LE', name: 'Luga Energy' } }), tarefa('LE-2', { project: { key: 'LE', name: 'Luga Energy' } })]);
    expect(estado.itens.filter((i) => i.projeto === 'luga')).toHaveLength(2);
    expect(estado.projetos.some((p) => p.id === 'jira-le')).toBe(false);
  });

  it('nome diferente continua criando o projeto do Jira', () => {
    const S = comProjeto('MetaMundi', '', 'MM');
    const { estado } = sync(S, [tarefa('CRM-1', { project: { key: 'CRM', name: 'CRMundi' } })]);
    expect(estado.itens.find((i) => i.id === 'CRM-1')!.projeto).toBe('jira-crm');
  });

  it('juntar: as demandas vão para o destino com o mesmo código e o projeto some; as próximas do Jira vão para o destino', () => {
    const S0 = comProjeto('MetaMundi', '', 'MM');
    const { estado: S1 } = sync(S0, [tarefa('CRM-1', { project: { key: 'CRM', name: 'CRMundi' } })]);
    const [S2] = juntarProjetos(S1, 'jira-crm', 'metamundi', T)!;
    expect(S2.projetos.some((p) => p.id === 'jira-crm')).toBe(false);
    expect(S2.itens.find((i) => i.id === 'CRM-1')!.projeto).toBe('metamundi');
    const { estado: S3, novas } = sync(S2, [tarefa('CRM-1', { project: { key: 'CRM', name: 'CRMundi' } }), tarefa('CRM-2', { project: { key: 'CRM', name: 'CRMundi' } })], T + H);
    expect(novas).toEqual(['CRM-2']);
    expect(S3.itens.find((i) => i.id === 'CRM-2')!.projeto).toBe('metamundi');
    expect(S3.projetos.some((p) => p.id === 'jira-crm')).toBe(false);
  });

  it('desfazer a junção traz o projeto de volta com as demandas que eram dele', () => {
    const S0 = comProjeto('MetaMundi', '', 'MM');
    const { estado: S1 } = sync(S0, [tarefa('CRM-1', { project: { key: 'CRM', name: 'CRMundi' } })]);
    const [S2, desfazer] = juntarProjetos(S1, 'jira-crm', 'metamundi', T)!;
    const S3 = desfazer(S2);
    expect(S3.projetos.map((p) => p.id)).toEqual(S1.projetos.map((p) => p.id));
    expect(S3.itens.find((i) => i.id === 'CRM-1')!.projeto).toBe('jira-crm');
  });

  it('não junta um projeto nele mesmo nem em um que não existe', () => {
    const S = montarExemplo(T);
    expect(juntarProjetos(S, 'funil', 'funil', T)).toBeNull();
    expect(juntarProjetos(S, 'funil', 'nao-existe', T)).toBeNull();
  });
});
