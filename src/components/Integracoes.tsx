import { useEffect, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useApp } from '../app/contexto';
import type { Integracao } from '../data/integracoes';
import { CORES } from '../domain/projetos';
import { dur, H } from '../domain/tempo';
import { Ico, vars } from './Icone';

const JQL_DICA = 'Em branco: as tarefas atribuídas a você que não estão concluídas, mais as concluídas nas últimas 2 semanas.';
const LINK_TOKEN = 'https://id.atlassian.com/manage-profile/security/api-tokens';

/** o formulário que acabou de abrir fica abaixo da lista: a gaveta rola até os botões dele */
const mostrar = (seletor: string, reduz: boolean) => document.querySelector(seletor)?.scrollIntoView({ block: 'nearest', behavior: reduz ? 'auto' : 'smooth' });

export function Integracoes({ onFechar }: { onFechar: () => void }) {
  const { integracoes, conexoes, t, deslocamentoH } = useApp();
  const agora = t - deslocamentoH * H;
  const [abrindo, setAbrindo] = useState<'jira' | 'agenda' | null>(null);
  const lista = conexoes.lista ?? [];
  const jiras = lista.filter((i) => i.tipo === 'jira');
  const agendas = lista.filter((i) => i.tipo === 'agenda');
  return (
    <div className="ficha" data-integracoes="">
      <div className="ficha__cab">
        <p className="ficha__id">Integrações</p>
        <button className="ficha__fechar" type="button" data-fechar="" aria-label="Fechar" onClick={onFechar}><Ico nome="fechar" /></button>
      </div>
      <h2 id="gaveta-h" className="ficha__h">Jira e agenda</h2>
      {!integracoes ? (
        <p className="ficha__salvo">As integrações precisam da sua conta no Supabase: os tokens ficam guardados lá, fora do navegador. O README mostra como ligar.</p>
      ) : (
        <>
          <section className="campo integ" aria-labelledby="integ-jira-h">
            <h3 id="integ-jira-h" className="campo__rot">Jira</h3>
            <p className="ficha__salvo">As tarefas entram no quadro com a marca <span className="origem">Jira</span>. O que você muda no PanicBoard fica só aqui, nada volta para o Jira.</p>
            {conexoes.lista === null && <p className="ficha__salvo">Carregando…</p>}
            {jiras.map((j) => <LinhaIntegracao key={j.id} i={j} erro={conexoes.jira.erros[j.id]} />)}
            {jiras.length > 0 && (
              <div className="integ__sync">
                <button className="btn btn--secondary" type="button" data-sincronizar="" disabled={conexoes.jira.rodando} onClick={() => void conexoes.jira.sincronizar(true)}>{conexoes.jira.rodando ? 'Lendo o Jira…' : 'Sincronizar agora'}</button>
                <p className="ficha__salvo" aria-live="polite">{conexoes.jira.quando ? `Última leitura há ${dur(agora - conexoes.jira.quando)}. Sozinho a cada 10 minutos.` : 'Lê sozinho a cada 10 minutos com o app aberto.'}</p>
              </div>
            )}
            {abrindo === 'jira'
              ? <FormJira onFim={() => setAbrindo(null)} />
              : conexoes.lista !== null && <div className="ficha__acoes"><button className={`btn ${jiras.length ? 'btn--secondary' : 'btn--primary'}`} type="button" data-conectar-jira="" onClick={() => setAbrindo('jira')}>{jiras.length ? 'Conectar mais Jiras' : 'Conectar o Jira'}</button></div>}
          </section>
          <section className="campo integ" aria-labelledby="integ-agenda-h">
            <h3 id="integ-agenda-h" className="campo__rot">Agendas</h3>
            <p className="ficha__salvo">Uma conexão só basta: a sua agenda principal do Google já traz as reuniões de todos os projetos. Na tela Agenda, cada reunião ganha a cor do projeto que ela citar no título (nome, sigla ou código da demanda).</p>
            {agendas.map((a) => <LinhaIntegracao key={a.id} i={a} />)}
            {abrindo === 'agenda'
              ? <FormAgenda n={agendas.length} onFim={() => setAbrindo(null)} />
              : conexoes.lista !== null && <BotoesAgenda temAgenda={agendas.length > 0} onLink={() => setAbrindo('agenda')} />}
          </section>
        </>
      )}
    </div>
  );
}

function BotoesAgenda({ temAgenda, onLink }: { temAgenda: boolean; onLink: () => void }) {
  const { integracoes } = useApp();
  const [indo, setIndo] = useState(false);
  const [erro, setErro] = useState('');
  const google = async () => {
    setIndo(true); setErro('');
    try {
      location.assign(await integracoes!.googleInicio(location.origin + location.pathname));
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não consegui abrir o Google.');
      setIndo(false);
    }
  };
  return (
    <>
      {erro && <p className="field__error" role="alert">{erro}</p>}
      <div className="ficha__acoes">
        <button className={`btn ${temAgenda ? 'btn--secondary' : 'btn--primary'}`} type="button" data-conectar-google="" disabled={indo} onClick={() => void google()}>{indo ? 'Abrindo o Google…' : temAgenda ? 'Conectar outra conta do Google' : 'Conectar com o Google'}</button>
        <button className="btn btn--secondary" type="button" data-conectar-agenda="" onClick={onLink}>Usar um link iCal</button>
      </div>
    </>
  );
}

function LinhaIntegracao({ i, erro }: { i: Integracao; erro?: string }) {
  const { integracoes, conexoes, avisar } = useApp();
  const [confirmando, setConfirmando] = useState(false);
  const [removendo, setRemovendo] = useState(false);
  const remover = async () => {
    if (!confirmando) { setConfirmando(true); return; }
    setRemovendo(true);
    try {
      await integracoes!.remover(i.id);
      await conexoes.recarregar();
      avisar(i.tipo === 'jira' ? `${i.nome} desconectado. As demandas que já vieram continuam no quadro.` : `Agenda ${i.nome} removida.`);
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'Não consegui remover.');
      setRemovendo(false); setConfirmando(false);
    }
  };
  return (
    <div className="integ__item" data-integracao={i.id} style={vars({ '--pc': i.config.cor ?? 'var(--ink)' })}>
      <div className="integ__txt">
        <p className="integ__nome">{i.tipo === 'agenda' && <span className="ptag__dot" />}{i.nome}</p>
        {i.tipo === 'jira' && <p className="ficha__salvo">{`Como ${i.config.quem ?? i.config.email}`}</p>}
        {i.tipo === 'agenda' && <p className="ficha__salvo">{i.config.fonte === 'google' ? 'Pelo Google, só leitura' : 'Pelo link iCal'}</p>}
        {i.tipo === 'jira' && <p className="ficha__salvo integ__jql">{i.config.jql}</p>}
        {erro && <p className="field__error">{erro}</p>}
      </div>
      <button className="chip" type="button" data-remover-integracao={i.id} disabled={removendo} onClick={() => void remover()} onBlur={() => !removendo && setConfirmando(false)}>{confirmando ? 'Confirmar' : 'Remover'}</button>
    </div>
  );
}

function FormJira({ onFim }: { onFim: () => void }) {
  const { integracoes, conexoes, avisar, reduz } = useApp();
  const jiras = (conexoes.lista ?? []).filter((i) => i.tipo === 'jira');
  // conectando outro Jira com o mesmo e-mail: o token já salvo serve, não precisa colar de novo
  const [d, setD] = useState({ email: jiras[0]?.config.email ?? '', segredo: '', jql: '' });
  // um campo por Jira: o botão ao lado acrescenta o próximo
  const [sites, setSites] = useState(['']);
  const mudarSite = (n: number, v: string) => { setSites((s) => s.map((x, k) => (k === n ? v : x))); setErro(''); };
  const maisUm = () => { flushSync(() => setSites((s) => [...s, ''])); document.querySelector<HTMLElement>(`#j-site-${sites.length}`)?.focus(); };
  const tirar = (n: number) => { flushSync(() => setSites((s) => s.filter((_, k) => k !== n))); document.querySelector<HTMLElement>(`#j-site-${Math.max(0, n - 1)}`)?.focus(); };
  const tokenSalvo = jiras.some((j) => j.config.email?.toLowerCase() === d.email.trim().toLowerCase());
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  useEffect(() => { mostrar('[data-form-jira] .ficha__acoes', reduz); document.querySelector<HTMLElement>('#j-site-0')?.focus({ preventScroll: true }); }, [reduz]);
  const mudar = (k: keyof typeof d, v: string) => { setD((x) => ({ ...x, [k]: v })); setErro(''); };
  const salvar = async (e: FormEvent) => {
    e.preventDefault();
    if (!sites.some((x) => x.trim()) || !d.email.trim() || (!d.segredo.trim() && !tokenSalvo)) { setErro('Preencha o endereço, o e-mail e o token.'); return; }
    setSalvando(true);
    try {
      const novas = await integracoes!.salvar({ tipo: 'jira', ...d, sites: sites.join('\n') });
      await conexoes.recarregar();
      avisar(`${novas.length === 1 ? `Jira ${novas[0].nome} conectado` : `${novas.length} Jiras conectados`}. Lendo as tarefas…`);
      onFim();
      void conexoes.jira.sincronizar(true);
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não consegui conectar.');
      setSalvando(false);
    }
  };
  return (
    <form className="integ__form" data-form-jira="" noValidate onSubmit={(e) => void salvar(e)}>
      <fieldset className="campo">
        <legend>Endereços do Jira</legend>
        {sites.map((x, n) => (
          <div key={n} className="integ__site">
            <input id={`j-site-${n}`} value={x} autoComplete="off" spellCheck={false} aria-label={`Endereço do Jira ${n + 1}`} aria-describedby="j-site-dica" placeholder={n === 0 ? 'empresa.atlassian.net' : 'outra-empresa.atlassian.net'}
              onChange={(e) => mudarSite(n, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && n === sites.length - 1 && x.trim()) { e.preventDefault(); maisUm(); } }} />
            {n === sites.length - 1
              ? <button className="integ__mais" type="button" data-mais-site="" aria-label="Adicionar outro Jira" data-tip="Adicionar outro Jira" disabled={!x.trim()} onClick={maisUm}><Ico nome="mais" /></button>
              : <button className="integ__mais" type="button" data-tirar-site={n} aria-label={`Tirar ${x || `o Jira ${n + 1}`}`} data-tip="Tirar" onClick={() => tirar(n)}><Ico nome="fechar" /></button>}
          </div>
        ))}
        <p className="ficha__salvo" id="j-site-dica">Participa de vários Jiras com o mesmo e-mail? Preencha um e clique no + para o próximo: as tarefas de todos entram no quadro, cada projeto com a sua cor.</p>
      </fieldset>
      <div className="campo">
        <label htmlFor="j-email">E-mail da conta do Jira</label>
        <input id="j-email" type="email" value={d.email} autoComplete="off" spellCheck={false} onChange={(e) => mudar('email', e.target.value)} />
      </div>
      <div className="campo">
        <label htmlFor="j-token">Token de API</label>
        <input id="j-token" type="password" value={d.segredo} autoComplete="off" spellCheck={false} aria-describedby="j-token-dica" placeholder={tokenSalvo ? 'Em branco, usa o token já salvo' : undefined} onChange={(e) => mudar('segredo', e.target.value)} />
        <p className="ficha__salvo" id="j-token-dica">{tokenSalvo
          ? 'Já tem um token salvo para este e-mail: deixe em branco para usar o mesmo.'
          : <>Crie em <a className="link" href={LINK_TOKEN} target="_blank" rel="noopener noreferrer">id.atlassian.com, em Tokens de API</a>, com o botão <b>Criar token de API</b> (o comum, sem escopos). Um token serve para os Jiras da sua conta. Fica guardado no seu Supabase e só é usado para ler.</>}</p>
      </div>
      <div className="campo">
        <label htmlFor="j-jql">Quais tarefas (JQL, opcional)</label>
        <input id="j-jql" value={d.jql} autoComplete="off" spellCheck={false} aria-describedby="j-jql-dica" placeholder="project = PORTAL AND assignee = currentUser()" onChange={(e) => mudar('jql', e.target.value)} />
        <p className="ficha__salvo" id="j-jql-dica">{JQL_DICA}</p>
      </div>
      {erro && <p className="field__error" role="alert">{erro}</p>}
      <div className="ficha__acoes">
        <button className="btn btn--primary" type="submit" disabled={salvando}>{salvando ? 'Testando a conexão…' : 'Conectar'}</button>
        <button className="btn btn--secondary" type="button" onClick={onFim}>Cancelar</button>
      </div>
    </form>
  );
}

function FormAgenda({ n, onFim }: { n: number; onFim: () => void }) {
  const { integracoes, conexoes, avisar, reduz } = useApp();
  const [d, setD] = useState({ nome: n ? '' : 'Google Agenda', segredo: '', cor: CORES[(n + 1) % CORES.length].cor });
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  useEffect(() => { mostrar('[data-form-agenda] .ficha__acoes', reduz); document.querySelector<HTMLElement>('#a-link')?.focus({ preventScroll: true }); }, [reduz]);
  const mudar = (k: keyof typeof d, v: string) => { setD((x) => ({ ...x, [k]: v })); setErro(''); };
  const salvar = async (e: FormEvent) => {
    e.preventDefault();
    if (!d.segredo.trim()) { setErro('Cole o link iCal da agenda.'); return; }
    setSalvando(true);
    try {
      const [nova] = await integracoes!.salvar({ tipo: 'agenda', ...d, nome: d.nome.trim() || 'Agenda' });
      await conexoes.recarregar();
      avisar(`Agenda ${nova.nome} adicionada.`, { rotulo: 'Ver a agenda', fn: () => { location.hash = '#/agenda'; } });
      window.dispatchEvent(new Event('panicboard:agenda'));
      onFim();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não consegui adicionar.');
      setSalvando(false);
    }
  };
  return (
    <form className="integ__form" data-form-agenda="" noValidate onSubmit={(e) => void salvar(e)}>
      <div className="campo">
        <label htmlFor="a-link">Link secreto da agenda (iCal)</label>
        <input id="a-link" type="password" value={d.segredo} autoComplete="off" spellCheck={false} aria-describedby="a-link-dica" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" onChange={(e) => mudar('segredo', e.target.value)} />
        <div className="ficha__salvo integ__passos" id="a-link-dica">
          <p><b>No Google Agenda:</b> abra as <a className="link" href="https://calendar.google.com/calendar/r/settings" target="_blank" rel="noopener noreferrer">Configurações</a>, clique na sua agenda (o seu nome, em Configurações das minhas agendas), desça até Integrar agenda e copie o <b>Endereço secreto no formato iCal</b>.</p>
          <p>No Outlook: Configurações › Calendário › Calendários compartilhados › Publicar um calendário › link ICS.</p>
          <p>Quem tem o link vê as reuniões: ele fica guardado no seu Supabase, fora do navegador.</p>
        </div>
      </div>
      <div className="campo">
        <label htmlFor="a-nome">Nome (opcional)</label>
        <input id="a-nome" value={d.nome} autoComplete="off" maxLength={80} placeholder="Agenda pessoal" onChange={(e) => mudar('nome', e.target.value)} />
      </div>
      <fieldset className="campo" aria-describedby="a-cor-dica"><legend>Cor</legend>
        <p className="ficha__salvo" id="a-cor-dica">Para as reuniões que não citam nenhum projeto.</p>
        <div className="opcoes">
        {CORES.map((c) => (
          <label key={c.cor} className="opc opc--proj" style={vars({ '--pc': c.cor, '--pt': c.tinta })}>
            <input type="radio" name="cor-agenda" value={c.cor} checked={d.cor === c.cor} onChange={() => mudar('cor', c.cor)} />
            <span><i className="ptag__dot" aria-hidden="true" />{c.nome}</span>
          </label>
        ))}
      </div></fieldset>
      {erro && <p className="field__error" role="alert">{erro}</p>}
      <div className="ficha__acoes">
        <button className="btn btn--primary" type="submit" disabled={salvando}>{salvando ? 'Abrindo a agenda…' : 'Adicionar'}</button>
        <button className="btn btn--secondary" type="button" onClick={onFim}>Cancelar</button>
      </div>
    </form>
  );
}
