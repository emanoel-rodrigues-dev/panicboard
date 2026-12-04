import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Integracao, Integracoes, RetornoGoogle } from '../data/integracoes';
import { CORES } from '../domain/projetos';
import { sincronizarJira, type LoteJira } from '../domain/jira';
import type { Estado } from '../domain/tipos';
import type { AcaoAviso } from './contexto';

/** de quanto em quanto tempo o Jira é lido sozinho, com o app aberto */
const INTERVALO_JIRA = 10 * 60e3;
/** sessionStorage: o retorno do Google, guardado pelo main.tsx até a conta abrir */
export const RETORNO_GOOGLE = 'panicboard.google';

function tirarRetornoGoogle(): RetornoGoogle | null {
  try {
    const r = sessionStorage.getItem(RETORNO_GOOGLE);
    sessionStorage.removeItem(RETORNO_GOOGLE);
    return r ? JSON.parse(r) : null;
  } catch { return null; }
}

export interface EstadoIntegracoes {
  /** null enquanto carrega (ou na demonstração, sem conta) */
  lista: Integracao[] | null;
  recarregar: () => Promise<void>;
  jira: { rodando: boolean; quando: number | null; erros: Record<string, string>; sincronizar: (manual: boolean) => Promise<void> };
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

export function useIntegracoes(
  servico: Integracoes | null,
  S: Estado,
  atualizar: (fn: (s: Estado) => Estado) => void,
  avisar: (msg: string, acao?: AcaoAviso) => void,
): EstadoIntegracoes {
  const [lista, setLista] = useState<Integracao[] | null>(null);
  const [rodando, setRodando] = useState(false);
  const [quando, setQuando] = useState<number | null>(null);
  const [erros, setErros] = useState<Record<string, string>>({});
  const atual = useRef(S);
  useEffect(() => { atual.current = S; }, [S]);
  const ocupado = useRef(false);
  const conhecidas = useRef<Integracao[] | null>(null);
  useEffect(() => { conhecidas.current = lista; }, [lista]);

  const recarregar = useCallback(async () => {
    if (!servico) return;
    try { setLista(await servico.listar()); } catch { setLista((l) => l ?? []); }
  }, [servico]);

  const sincronizar = useCallback(async (manual: boolean) => {
    if (!servico || ocupado.current) return;
    ocupado.current = true;
    setRodando(true);
    try {
      const lotes = await servico.jira();
      setErros(Object.fromEntries(lotes.filter((l) => l.erro).map((l) => [l.id, l.erro!])));
      setQuando(Date.now());
      if (!lotes.length) { if (manual) avisar('Nenhum Jira conectado.'); return; }
      const ok: LoteJira[] = lotes.filter((l) => l.tarefas).map((l) => ({ site: l.site, tarefas: l.tarefas! }));
      const t = Date.now();
      // a conta para o aviso usa o estado de agora; a mudança em si roda sobre o estado mais novo
      const { estado, novas, atualizadas } = sincronizarJira(atual.current, ok, t);
      // grava também quando só a base mudou (o Jira chegou no mesmo valor que já estava aqui)
      if (estado !== atual.current) atualizar((s) => sincronizarJira(s, ok, t).estado);
      const falhou = lotes.find((l) => l.erro);
      const partes = [novas.length && plural(novas.length, 'tarefa nova', 'tarefas novas'), atualizadas.length && plural(atualizadas.length, 'atualizada', 'atualizadas')].filter(Boolean);
      if (partes.length) avisar(`Jira: ${partes.join(', ')}.`, novas.length ? { rotulo: 'Ver no quadro', fn: () => { location.hash = '#/quadro'; } } : undefined);
      else if (falhou && manual) avisar(`Jira: ${falhou.erro}`);
      else if (manual) avisar('Jira em dia. Nada mudou desde a última leitura.');
    } catch (e) {
      if (manual) avisar(e instanceof Error ? e.message : 'Não consegui ler o Jira.');
    } finally {
      ocupado.current = false;
      setRodando(false);
    }
  }, [servico, atualizar, avisar]);

  useEffect(() => {
    if (!servico) return;
    let vivo = true;
    servico.listar().then((l) => { if (vivo) setLista(l); }, () => { if (vivo) setLista((l) => l ?? []); });
    return () => { vivo = false; };
  }, [servico]);

  // voltou do Google: conclui a conexão e mostra a agenda
  useEffect(() => {
    const retorno = servico && tirarRetornoGoogle();
    if (!servico || !retorno) return;
    void (async () => {
      try {
        const n = (await servico.listar()).filter((i) => i.tipo === 'agenda').length;
        const [nova] = await servico.googleConcluir({ ...retorno, cor: CORES[(n + 1) % CORES.length].cor });
        setLista(await servico.listar());
        avisar(`Agenda ${nova.nome} conectada pelo Google.`);
        window.dispatchEvent(new Event('panicboard:agenda'));
      } catch (e) {
        avisar(e instanceof Error ? e.message : 'Não consegui conectar o Google.');
      }
    })();
  }, [servico, avisar]);

  // o Jira é lido logo depois de abrir, a cada 10 minutos e ao voltar para a aba depois disso
  useEffect(() => {
    if (!servico) return;
    let ultima = 0;
    const rodar = () => {
      ultima = Date.now();
      // sem nenhum Jira conectado, não chama a função à toa
      if (conhecidas.current && !conhecidas.current.some((i) => i.tipo === 'jira')) return;
      void sincronizar(false);
    };
    const inicio = setTimeout(rodar, 1500);
    const ciclo = setInterval(() => { if (document.visibilityState === 'visible') rodar(); }, INTERVALO_JIRA);
    const voltou = () => { if (document.visibilityState === 'visible' && Date.now() - ultima > INTERVALO_JIRA) rodar(); };
    document.addEventListener('visibilitychange', voltou);
    return () => { clearTimeout(inicio); clearInterval(ciclo); document.removeEventListener('visibilitychange', voltou); };
  }, [servico, sincronizar]);

  return useMemo(() => ({ lista, recarregar, jira: { rodando, quando, erros, sincronizar } }), [lista, recarregar, rodando, quando, erros, sincronizar]);
}
