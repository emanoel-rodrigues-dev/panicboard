// Integrações (Jira e agendas): conversa com a função "integracoes" do Supabase, que guarda os tokens
// e busca os dados lá fora. O navegador nunca vê o token do Jira nem o link secreto da agenda.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EventoGoogle } from '../domain/agenda';
import type { TarefaJira } from '../domain/jira';

export interface Integracao {
  id: string;
  tipo: 'jira' | 'agenda';
  nome: string;
  /** fonte 'google': agenda conectada pelo botão (sem fonte: link iCal) */
  config: { site?: string; email?: string; jql?: string; quem?: string; cor?: string; fonte?: 'google' };
  criado: string;
}

export type NovaIntegracao =
  /** sites: um ou vários endereços (um por linha); segredo em branco usa o token já salvo para o mesmo e-mail */
  | { tipo: 'jira'; sites: string; email: string; segredo: string; jql: string }
  | { tipo: 'agenda'; nome: string; cor: string; segredo: string };

export interface LoteJiraResposta { id: string; site: string; tarefas?: TarefaJira[]; erro?: string }
export interface AgendaResposta { id: string; ics?: string; google?: EventoGoogle[]; erro?: string }
/** o que o Google mandou de volta para o PanicBoard, guardado até a conta abrir */
export interface RetornoGoogle { code?: string; state: string; erro?: string }

export interface Integracoes {
  listar(): Promise<Integracao[]>;
  salvar(d: NovaIntegracao): Promise<Integracao[]>;
  remover(id: string): Promise<void>;
  jira(): Promise<LoteJiraResposta[]>;
  agenda(janela: { de: number; ate: number }): Promise<AgendaResposta[]>;
  /** endereço do Google para pedir a permissão; volta: este PanicBoard */
  googleInicio(volta: string): Promise<string>;
  googleConcluir(r: RetornoGoogle & { cor: string }): Promise<Integracao[]>;
}

export function integracoesSupabase(db: SupabaseClient): Integracoes {
  async function chamar<T>(corpo: object): Promise<T> {
    const { data, error } = await db.functions.invoke('integracoes', { body: corpo });
    if (!error) return data as T;
    const resposta = (error as { context?: Response }).context;
    if (resposta?.status === 404) throw new Error('A função de integrações não está publicada no seu Supabase. O README mostra como publicar.');
    const msg = await resposta?.json().then((d: { erro?: string }) => d.erro).catch(() => undefined);
    throw new Error(msg ?? 'Não consegui falar com a integração. Confira a internet e tente de novo.');
  }
  return {
    async listar() {
      const { data, error } = await db.from('integracoes').select('id, tipo, nome, config, criado').order('criado');
      if (error) throw new Error('Não consegui ler as integrações.');
      return data as Integracao[];
    },
    async salvar(d) { return (await chamar<{ integracoes: Integracao[] }>({ acao: 'salvar', ...d })).integracoes; },
    async remover(id) {
      const { error } = await db.from('integracoes').delete().eq('id', id);
      if (error) throw new Error('Não consegui remover. Tente de novo.');
    },
    async jira() { return (await chamar<{ lotes: LoteJiraResposta[] }>({ acao: 'jira' })).lotes; },
    async agenda(janela) { return (await chamar<{ agendas: AgendaResposta[] }>({ acao: 'agenda', ...janela })).agendas; },
    async googleInicio(volta) { return (await chamar<{ url: string }>({ acao: 'google-inicio', volta })).url; },
    async googleConcluir(r) { return (await chamar<{ integracoes: Integracao[] }>({ acao: 'google-concluir', ...r })).integracoes; },
  };
}
