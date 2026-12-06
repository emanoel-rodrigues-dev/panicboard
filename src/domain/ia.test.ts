import { describe, expect, it } from 'vitest';
import { aplicarAcaoIa, contextoDoQuadro, descreverAcaoIa } from './ia';
import { montarExemplo } from './seed';

const T = Date.parse('2026-11-16T15:00:00Z');

describe('contexto do quadro para a IA', () => {
  it('traz a hora, os projetos e as demandas com código, projeto e status', () => {
    const S = montarExemplo(T);
    const c = contextoDoQuadro(S, T, 'America/Sao_Paulo');
    expect(c).toContain('Agora: 2026-11-16T15:00:00.000Z (fuso da pessoa: America/Sao_Paulo)');
    expect(c).toContain('funil | Funil CRM | FN');
    const i = S.itens.find((x) => x.status !== 'feito')!;
    expect(c).toContain(`${i.id} | ${i.projeto} | ${i.status}`);
  });
});

describe('propostas da IA', () => {
  it('criar: entra no projeto com o próximo código, a fazer e média por padrão', () => {
    const S = montarExemplo(T);
    const r = aplicarAcaoIa(S, { nome: 'criar_demanda', args: { titulo: 'Ligar para o cliente', projeto: 'funil', prazo: '2026-11-17T12:00:00-03:00' } }, T);
    if ('erro' in r) throw new Error(r.erro);
    const item = r.estado.itens.find((i) => i.id === r.id)!;
    expect(item).toMatchObject({ projeto: 'funil', titulo: 'Ligar para o cliente', status: 'fazer', prioridade: 'media', prazo: '2026-11-17T15:00:00.000Z' });
    expect(item.historico[0].texto).toBe('Criada pela IA');
  });

  it('criar em projeto que não existe não muda nada', () => {
    const S = montarExemplo(T);
    expect(aplicarAcaoIa(S, { nome: 'criar_demanda', args: { titulo: 'X', projeto: 'nao-existe' } }, T)).toEqual({ erro: 'Projeto não encontrado.' });
  });

  it('editar: muda só o que veio; prazo vazio tira o prazo; prazo inválido não mexe', () => {
    const S = montarExemplo(T);
    const i = S.itens.find((x) => x.prazo && x.status !== 'feito')!;
    const r = aplicarAcaoIa(S, { nome: 'editar_demanda', args: { id: i.id, status: 'revisao', prazo: '' } }, T);
    if ('erro' in r) throw new Error(r.erro);
    expect(r.estado.itens.find((x) => x.id === i.id)).toMatchObject({ status: 'revisao', prazo: null, titulo: i.titulo });
    const r2 = aplicarAcaoIa(S, { nome: 'editar_demanda', args: { id: i.id, prazo: 'amanhã' } }, T);
    if ('erro' in r2) throw new Error(r2.erro);
    expect(r2.estado.itens.find((x) => x.id === i.id)!.prazo).toBe(i.prazo);
  });

  it('editar demanda do Jira não muda título nem descrição', () => {
    const S0 = montarExemplo(T);
    const i = S0.itens[0];
    const S = { ...S0, itens: S0.itens.map((x) => (x.id === i.id ? { ...x, origem: { tipo: 'jira' as const, site: 's.atlassian.net', chave: 'A-1', base: { titulo: x.titulo, status: x.status, prioridade: x.prioridade, prazo: x.prazo, descricao: x.descricao } } } : x)) };
    const r = aplicarAcaoIa(S, { nome: 'editar_demanda', args: { id: i.id, titulo: 'Outro', prioridade: 'alta' } }, T);
    if ('erro' in r) throw new Error(r.erro);
    expect(r.estado.itens.find((x) => x.id === i.id)).toMatchObject({ titulo: i.titulo, prioridade: 'alta' });
  });

  it('excluir: tira do quadro; código que não existe vira erro', () => {
    const S = montarExemplo(T);
    const id = S.itens[0].id;
    const r = aplicarAcaoIa(S, { nome: 'excluir_demanda', args: { id } }, T);
    if ('erro' in r) throw new Error(r.erro);
    expect(r.estado.itens.some((x) => x.id === id)).toBe(false);
    expect(aplicarAcaoIa(S, { nome: 'excluir_demanda', args: { id: 'ZZ-99' } }, T)).toEqual({ erro: 'Essa demanda não existe.' });
  });

  it('a descrição da proposta diz o que vai acontecer', () => {
    const S = montarExemplo(T);
    expect(descreverAcaoIa(S, { nome: 'criar_demanda', args: { titulo: 'Ligar', projeto: 'funil' } }).texto).toBe('Criar “Ligar” em Funil');
    expect(descreverAcaoIa(S, { nome: 'editar_demanda', args: { id: S.itens[0].id } }).erro).toBe('Nada para mudar.');
  });
});
