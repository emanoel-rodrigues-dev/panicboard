import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/contexto';
import { Ico, TagProjeto, vars } from '../components/Icone';
import { momento, porDia, projetoDaReuniao, reunioesDoGoogle, type Reuniao } from '../domain/agenda';
import { proj } from '../domain/projetos';
import type { Projeto } from '../domain/tipos';
import { dur, H, p2 } from '../domain/tempo';

/** a última leitura fica guardada neste aparelho: a agenda abre na hora e funciona sem rede */
const CACHE = 'panicboard.agenda';
const ATUALIZAR = 15 * 60e3;
const DIAS = 8;

interface Lida { em: number; reunioes: Reuniao[]; erros: Record<string, string> }

function lerCache(): Lida | null {
  try { return JSON.parse(localStorage.getItem(CACHE) ?? 'null'); } catch { return null; }
}

const hora = (ms: number) => { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const inicioDoDia = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function Agenda() {
  const { S, integracoes, conexoes, abrirIntegracoes, t, deslocamentoH, avisar } = useApp();
  const [lida, setLida] = useState<Lida | null>(lerCache);
  const [lendo, setLendo] = useState(false);
  const agendas = (conexoes.lista ?? []).filter((i) => i.tipo === 'agenda');
  const temAgenda = agendas.length > 0;

  const ler = useCallback(async (manual: boolean) => {
    if (!integracoes) return;
    setLendo(true);
    try {
      const de = inicioDoDia(Date.now()) - 24 * 3600e3, ate = de + 16 * 24 * 3600e3;
      const [respostas, { reunioesDoIcs }] = await Promise.all([integracoes.agenda({ de, ate }), import('../domain/ics')]);
      const erros: Record<string, string> = {};
      const reunioes = respostas.flatMap((r) => {
        if (r.google && !r.erro) return reunioesDoGoogle(r.google, r.id);
        if (r.erro || !r.ics) { erros[r.id] = r.erro ?? 'Não consegui abrir a agenda.'; return []; }
        try { return reunioesDoIcs(r.ics, r.id, de, ate); } catch { erros[r.id] = 'O arquivo da agenda veio com defeito.'; return []; }
      });
      const nova = { em: Date.now(), reunioes, erros };
      setLida(nova);
      try { localStorage.setItem(CACHE, JSON.stringify(nova)); } catch { /* cheio: fica só na memória */ }
      if (manual) avisar(Object.keys(erros).length ? 'Agenda atualizada, mas uma das agendas não abriu.' : 'Agenda atualizada.');
    } catch (e) {
      if (manual) avisar(e instanceof Error ? e.message : 'Não consegui ler a agenda.');
    } finally {
      setLendo(false);
    }
  }, [integracoes, avisar]);

  // lê ao abrir (se a cópia guardada tiver mais de 5 minutos), a cada 15 minutos e quando uma agenda é adicionada
  useEffect(() => {
    if (!integracoes || !temAgenda) return;
    const idade = Date.now() - (lerCache()?.em ?? 0);
    const primeira = setTimeout(() => void ler(false), idade > 5 * 60e3 ? 0 : ATUALIZAR - idade);
    const ciclo = setInterval(() => { if (document.visibilityState === 'visible') void ler(false); }, ATUALIZAR);
    const nova = () => void ler(false);
    window.addEventListener('panicboard:agenda', nova);
    return () => { clearTimeout(primeira); clearInterval(ciclo); window.removeEventListener('panicboard:agenda', nova); };
  }, [integracoes, temAgenda, ler]);

  const hoje = inicioDoDia(t);
  const ids = new Set(agendas.map((a) => a.id));
  const visiveis = (lida?.reunioes ?? []).filter((r) => ids.has(r.agenda) && r.fim > hoje && r.inicio < hoje + DIAS * 24 * 3600e3);
  const dias = porDia(visiveis, t);
  const falhas = agendas.filter((a) => lida?.erros[a.id]);

  return (
    <section className="tela" aria-labelledby="agenda-h">
      <div className="wrap">
        <div className="tela__topo">
          <h1 id="agenda-h" tabIndex={-1}>Agenda</h1>
          {integracoes && temAgenda && (
            <div className="btn-row">
              <button className="btn btn--secondary" type="button" data-agenda-ler="" disabled={lendo} onClick={() => void ler(true)}>{lendo ? 'Lendo…' : 'Atualizar'}</button>
              <button className="btn btn--secondary" type="button" data-abrir-integracoes="" onClick={abrirIntegracoes}>Agendas</button>
            </div>
          )}
        </div>
        {!integracoes ? (
          <p className="ideias__vazio">A agenda precisa da sua conta no Supabase: o link das agendas fica guardado lá, fora do navegador. O README mostra como ligar.</p>
        ) : conexoes.lista === null ? (
          <p className="ficha__salvo">Carregando…</p>
        ) : !temAgenda ? (
          <div className="ideias__vazio" data-agenda-vazia="">
            <p>Nenhuma agenda conectada. Conecte o seu Google Agenda para ver aqui as reuniões de todos os projetos.</p>
            <div className="btn-row"><button className="btn btn--primary" type="button" data-abrir-integracoes="" onClick={abrirIntegracoes}>Conectar o Google Agenda</button></div>
          </div>
        ) : (
          <>
            <div className="agenda__legenda">
              {agendas.map((a) => <span key={a.id} className="ptag" style={vars({ '--pc': a.config.cor ?? 'var(--ink)' })}><span className="ptag__dot" />{a.nome}</span>)}
              <span className="ficha__salvo" aria-live="polite">{lendo && !lida ? 'Lendo as agendas…' : lida ? `Lida há ${dur(t - deslocamentoH * H - lida.em)}` : ''}</span>
            </div>
            {falhas.map((a) => <p key={a.id} className="field__error">{`${a.nome}: ${lida!.erros[a.id]}`}</p>)}
            {lida && !dias.length && <p className="ideias__vazio">{`Nenhuma reunião nos próximos ${DIAS} dias.`}</p>}
            <div className="agenda" data-agenda="">
              {dias.map((d) => (
                <section key={d.dia} className="agenda__dia" aria-labelledby={`dia-${d.dia}`}>
                  <h2 className="raia__h" id={`dia-${d.dia}`}><span>{d.rotulo}</span><span className="raia__n">{d.reunioes.length}</span></h2>
                  <ol className="agenda__lista">
                    {d.reunioes.map((r) => {
                      // a reunião que cita um projeto ganha a cor e a etiqueta dele; as outras ficam com a cor da agenda
                      const pid = projetoDaReuniao(r, S.projetos, S.itens);
                      const a = agendas.find((x) => x.id === r.agenda);
                      return <LinhaReuniao key={r.id} r={r} projeto={pid ? proj(S.projetos, pid) : null} cor={a?.config.cor} nomeAgenda={a?.nome ?? ''} t={t} />;
                    })}
                  </ol>
                </section>
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function LinhaReuniao({ r, projeto, cor, nomeAgenda, t }: { r: Reuniao; projeto: Projeto | null; cor?: string; nomeAgenda: string; t: number }) {
  const m = r.diaInteiro ? (r.fim <= t ? 'passou' : 'depois') : momento(r, t);
  const quando = r.diaInteiro ? 'Dia todo' : `${hora(r.inicio)}–${hora(r.fim)}`;
  return (
    <li className={`reuniao reuniao--${m}`} data-reuniao={r.id} data-projeto={projeto?.id} style={vars({ '--pc': projeto?.cor ?? cor ?? 'var(--ink)' })}>
      <span className="reuniao__hora">{quando}</span>
      <span className="reuniao__txt">
        <span className="reuniao__tit">{r.titulo}</span>
        <span className="reuniao__sub">{projeto ? <TagProjeto p={projeto} /> : <><span className="ptag__dot" />{nomeAgenda}</>}{r.local && !r.local.startsWith('http') ? ` · ${r.local}` : ''}</span>
      </span>
      {m === 'agora' && <span className="reuniao__agora">Agora</span>}
      {m === 'logo' && <span className="reuniao__agora">{`Em ${dur(r.inicio - t)}`}</span>}
      {r.link && m !== 'passou' && (
        <a className="btn btn--secondary reuniao__entrar" href={r.link} target="_blank" rel="noopener noreferrer" aria-label={`Entrar na reunião ${r.titulo}`}>
          <Ico nome="seta" /><span>Entrar</span>
        </a>
      )}
    </li>
  );
}
