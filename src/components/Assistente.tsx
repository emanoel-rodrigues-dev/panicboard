import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useApp } from '../app/contexto';
import type { AcaoIa } from '../data/integracoes';
import { aplicarAcaoIa, contextoDoQuadro, descreverAcaoIa } from '../domain/ia';
import { Ico } from './Icone';

interface Proposta { acao: AcaoIa; feita?: string; erro?: string }
interface Mensagem { quem: 'eu' | 'ia'; texto: string; propostas?: Proposta[] }

const FUSO = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } })();

/** botão no canto: conversa com a IA (Gemini, com a chave da pessoa); as mudanças que ela propõe só entram quando a pessoa aplica */
export function Assistente() {
  const { S, t, integracoes, conexoes, atualizar, avisar, abrirIntegracoes, abrirFicha } = useApp();
  const [aberto, setAberto] = useState(false);
  const [msgs, setMsgs] = useState<Mensagem[]>([]);
  const [texto, setTexto] = useState('');
  const [pensando, setPensando] = useState(false);
  const lista = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  const conectada = (conexoes.lista ?? []).some((i) => i.tipo === 'ia');

  useEffect(() => { lista.current?.scrollTo({ top: lista.current.scrollHeight }); }, [msgs, pensando]);
  useEffect(() => { if (aberto) campo.current?.focus(); }, [aberto]);

  const enviar = async (e?: FormEvent) => {
    e?.preventDefault();
    const pedido = texto.trim();
    if (!pedido || pensando || !integracoes) return;
    const conversa: Mensagem[] = [...msgs, { quem: 'eu', texto: pedido }];
    setMsgs(conversa); setTexto(''); setPensando(true);
    try {
      const r = await integracoes.ia({ mensagens: conversa.map(({ quem, texto: x }) => ({ quem, texto: x })), contexto: contextoDoQuadro(S, t, FUSO) });
      setMsgs((m) => [...m, { quem: 'ia', texto: r.texto || (r.acoes.length ? 'Proponho isto:' : 'Não entendi. Pode explicar de outro jeito?'), propostas: r.acoes.map((acao) => ({ acao })) }]);
    } catch (err) {
      setMsgs((m) => [...m, { quem: 'ia', texto: err instanceof Error ? err.message : 'Não consegui falar com a IA.' }]);
    } finally { setPensando(false); }
  };

  /** aplica as propostas indicadas (de uma mensagem) em sequência, numa mudança só */
  const aplicar = (n: number, quais: number[]) => {
    const m = msgs[n];
    if (!m?.propostas) return;
    let estado = S;
    const novas = [...m.propostas];
    for (const k of quais) {
      const p = novas[k];
      if (p.feita || p.erro) continue;
      const r = aplicarAcaoIa(estado, p.acao, t);
      if ('erro' in r) novas[k] = { ...p, erro: r.erro };
      else { estado = r.estado; novas[k] = { ...p, feita: r.id }; }
    }
    if (estado !== S) atualizar(() => estado);
    setMsgs((ms) => ms.map((x, i) => (i === n ? { ...x, propostas: novas } : x)));
    const feitas = quais.filter((k) => novas[k].feita && !m.propostas![k].feita).length;
    if (feitas) avisar(feitas === 1 ? 'Mudança da IA aplicada.' : `${feitas} mudanças da IA aplicadas.`);
  };

  const teclas = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar(); }
    if (e.key === 'Escape') setAberto(false);
  };

  return (
    <>
      <button className="ia__fab" type="button" data-ia-abrir="" aria-label="Assistente de IA" aria-expanded={aberto} data-tip="Assistente de IA" onClick={() => setAberto((a) => !a)}>
        <Ico nome={aberto ? 'fechar' : 'ia'} />
      </button>
      {aberto && (
        <section className={`ia__painel${conectada ? '' : ' ia__painel--vazio'}`} data-ia-painel="" role="dialog" aria-label="Assistente de IA" onKeyDown={(e) => { if (e.key === 'Escape') setAberto(false); }}>
          <div className="ia__cab">
            <p className="ia__titulo"><Ico nome="ia" />Assistente</p>
            <button className="ficha__fechar" type="button" aria-label="Fechar o assistente" onClick={() => setAberto(false)}><Ico nome="fechar" /></button>
          </div>
          {!conectada ? (
            <div className="ia__vazio">
              <p>Conecte a IA com a sua chave do Gemini para criar, editar e excluir demandas conversando.</p>
              <button className="btn btn--primary" type="button" onClick={() => { setAberto(false); abrirIntegracoes(); }}>Conectar em Integrações</button>
            </div>
          ) : (
            <>
              <div className="ia__msgs" ref={lista} aria-live="polite">
                {!msgs.length && <p className="ia__dica">Peça, por exemplo: “cria uma tarefa no Funil para ligar pro cliente amanhã às 10h”, “o que está atrasado?” ou “move a FN-31 para em revisão”.</p>}
                {msgs.map((m, n) => (
                  <div key={n} className={`ia__msg ia__msg--${m.quem}`}>
                    <p>{m.texto}</p>
                    {!!m.propostas?.length && (
                      <div className="ia__propostas">
                        {m.propostas.map((p, k) => {
                          const d = descreverAcaoIa(S, p.acao);
                          const erro = p.erro ?? (p.feita ? undefined : d.erro);
                          return (
                            <div key={k} className="ia__proposta" data-proposta={p.acao.nome}>
                              <span>{d.texto}</span>
                              {p.feita
                                ? (p.acao.nome === 'excluir_demanda' ? <span className="ia__ok">Excluída</span> : <button className="chip" type="button" onClick={() => { setAberto(false); abrirFicha(p.feita!); }}>{`Abrir ${p.feita}`}</button>)
                                : erro ? <span className="field__error">{erro}</span>
                                : <button className="chip" type="button" data-aplicar="" onClick={() => aplicar(n, [k])}>Aplicar</button>}
                            </div>
                          );
                        })}
                        {m.propostas.filter((p) => !p.feita && !p.erro && !descreverAcaoIa(S, p.acao).erro).length > 1 && (
                          <button className="btn btn--secondary" type="button" data-aplicar-todas="" onClick={() => aplicar(n, m.propostas!.map((_, k) => k))}>Aplicar todas</button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {pensando && <p className="ia__msg ia__msg--ia ia__pensando">Pensando…</p>}
              </div>
              <form className="ia__form" onSubmit={(e) => void enviar(e)}>
                <label className="sr" htmlFor="ia-texto">Mensagem para a IA</label>
                <textarea id="ia-texto" ref={campo} rows={2} value={texto} placeholder="Escreva para a IA…" onChange={(e) => setTexto(e.target.value)} onKeyDown={teclas} />
                <button className="btn btn--primary" type="submit" aria-label="Enviar" disabled={pensando || !texto.trim()}><Ico nome="seta" /></button>
              </form>
            </>
          )}
        </section>
      )}
    </>
  );
}
