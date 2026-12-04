// Reuniões dos calendários (link iCal do Google Agenda ou do Outlook): o tipo e o que a tela usa.
// A leitura do arquivo .ics fica em ics.ts, que só é baixado quando a Agenda abre.
import { fmtRot } from './tempo';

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
