// Reuniões dos calendários (link iCal do Google Agenda ou do Outlook, ou o botão do Google): o tipo e o que a tela usa.
// A leitura do arquivo .ics fica em ics.ts, que só é baixado quando a Agenda abre.
import { fmtRot } from './tempo';
import type { Item, Projeto } from './tipos';

export interface Reuniao {
  id: string;
  titulo: string;
  inicio: number;
  fim: number;
  diaInteiro: boolean;
  local: string;
  /** link da chamada (Meet, Teams, Zoom), quando a reunião tem */
  link: string | null;
  /** id da agenda (conexão) de onde veio */
  agenda: string;
  /** ausente nas reuniões lidas antes desse campo */
  descricao?: string;
}

/** link de chamada escrito no local ou na descrição */
export const LINK = /https:\/\/(?:meet\.google\.com\/[a-z0-9-]+|[\w.-]*zoom\.us\/[^\s"<>\\]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>\\]+|teams\.live\.com\/meet\/[^\s"<>\\]+)/i;

/** evento como a API do Google Agenda devolve (só os campos usados) */
export interface EventoGoogle {
  id: string;
  status?: string;
  eventType?: string;
  summary?: string;
  description?: string;
  location?: string;
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  attendees?: { self?: boolean; responseStatus?: string }[];
}

/** "2026-12-24" (dia inteiro) é o começo do dia aqui, como no .ics */
const quando = (q: EventoGoogle['start']) => {
  if (q.dateTime) return Date.parse(q.dateTime);
  const m = q.date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN;
};

/** Reuniões que vieram pelo botão do Google (os eventos já vêm com as repetições abertas). */
export function reunioesDoGoogle(eventos: EventoGoogle[], agenda: string): Reuniao[] {
  const saida: Reuniao[] = [];
  for (const e of eventos) {
    if (e.status === 'cancelled' || e.eventType === 'workingLocation') continue;
    if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
    const inicio = quando(e.start);
    let fim = quando(e.end);
    if (Number.isNaN(inicio)) continue;
    if (!(fim > inicio)) fim = inicio + (e.start.dateTime ? 0 : 24 * 3600e3);
    const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video' && p.uri?.startsWith('https://'))?.uri;
    saida.push({
      id: `${agenda}:${e.id}`,
      titulo: e.summary?.trim() || 'Sem título',
      inicio, fim, diaInteiro: !e.start.dateTime,
      local: e.location?.trim() ?? '',
      link: e.hangoutLink ?? video ?? `${e.location ?? ''}\n${e.description ?? ''}`.match(LINK)?.[0] ?? null,
      agenda,
      descricao: (e.description ?? '').trim().slice(0, 1000),
    });
  }
  return saida.sort((a, b) => a.inicio - b.inicio || a.titulo.localeCompare(b.titulo));
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * O projeto que a reunião cita no título ou na descrição; null se não citar nenhum.
 * Vale, nesta ordem: o código de uma demanda (PAY-212, PF-14), o nome ou o nome curto do projeto
 * (palavra inteira, sem ligar para acento e maiúscula, 3 letras ou mais) e a sigla escrita em maiúsculas.
 * Entre nomes, o mais longo vence ("App Mobile" ganha de "App").
 */
export function projetoDaReuniao(r: Pick<Reuniao, 'titulo' | 'descricao'>, projetos: Projeto[], itens: Pick<Item, 'id' | 'projeto'>[]): string | null {
  const ativos = projetos.filter((p) => !p.arquivado);
  const original = `${r.titulo}\n${r.descricao ?? ''}`;
  for (const m of original.matchAll(/\b[A-Z][A-Z0-9]{0,9}-\d+\b/g)) {
    const i = itens.find((x) => x.id === m[0]);
    if (i && ativos.some((p) => p.id === i.projeto)) return i.projeto;
  }
  const texto = semAcento(original);
  let melhor: { id: string; n: number } | null = null;
  const achou = (id: string, n: number) => { if (!melhor || n > melhor.n) melhor = { id, n }; };
  for (const p of ativos) {
    for (const termo of new Set([p.nome, p.curto].map((x) => semAcento(x).trim()))) {
      if (termo.length >= 3 && new RegExp(`(^|[^a-z0-9])${escapar(termo)}($|[^a-z0-9])`).test(texto)) achou(p.id, termo.length);
    }
    if (p.sigla.length >= 2 && new RegExp(`(^|[^A-Za-z0-9])${escapar(p.sigla)}($|[^A-Za-z0-9])`).test(original)) achou(p.id, p.sigla.length);
  }
  return (melhor as { id: string } | null)?.id ?? null;
}

export type Momento = 'passou' | 'agora' | 'logo' | 'depois';

/** "logo": começa nos próximos 15 minutos */
export function momento(r: Reuniao, t: number): Momento {
  if (r.fim <= t) return 'passou';
  if (r.inicio <= t) return 'agora';
  return r.inicio - t <= 15 * 60e3 ? 'logo' : 'depois';
}

const chaveDia = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** reuniões agrupadas por dia, em ordem de horário (o dia em que começam, ou hoje se começaram antes e ainda não acabaram) */
export function porDia(reunioes: Reuniao[], t: number): { dia: string; rotulo: string; reunioes: Reuniao[] }[] {
  const hoje = new Date(t);
  const amanha = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 1);
  const dias = new Map<string, { dia: string; rotulo: string; reunioes: Reuniao[] }>();
  for (const r of [...reunioes].sort((a, b) => a.inicio - b.inicio || a.titulo.localeCompare(b.titulo))) {
    const d = new Date(Math.max(r.inicio, new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()).getTime()));
    const k = chaveDia(d);
    const data = fmtRot.format(d);
    const rotulo = k === chaveDia(hoje) ? 'Hoje' : k === chaveDia(amanha) ? 'Amanhã' : data.charAt(0).toUpperCase() + data.slice(1);
    if (!dias.has(k)) dias.set(k, { dia: k, rotulo, reunioes: [] });
    dias.get(k)!.reunioes.push(r);
  }
  return [...dias.values()];
}
