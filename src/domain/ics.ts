// Lê o arquivo .ics de uma agenda: fusos do próprio arquivo, reuniões que se repetem e ocorrências remarcadas.
import ICAL from 'ical.js';
import type { Reuniao } from './agenda';

const LINK = /https:\/\/(?:meet\.google\.com\/[a-z0-9-]+|[\w.-]*zoom\.us\/[^\s"<>\\]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>\\]+|teams\.live\.com\/meet\/[^\s"<>\\]+)/i;
/** reuniões que se repetem: até onde contar as ocorrências (uma diária de 10 anos cabe) */
const MAX_OCORRENCIAS = 5000;

const texto = (c: ICAL.Component, nome: string) => {
  const v = c.getFirstPropertyValue(nome);
  return typeof v === 'string' ? v.trim() : '';
};

function linkDa(c: ICAL.Component): string | null {
  const conferencia = texto(c, 'x-google-conference');
  if (conferencia.startsWith('https://')) return conferencia;
  for (const campo of ['location', 'url', 'description']) {
    const m = texto(c, campo).match(LINK);
    if (m) return m[0];
  }
  return null;
}

const cancelada = (c: ICAL.Component) => texto(c, 'status').toUpperCase() === 'CANCELLED';

function montar(c: ICAL.Component, inicio: ICAL.Time, fim: ICAL.Time, agenda: string): Reuniao {
  const i = inicio.toJSDate().getTime();
  let f = fim.toJSDate().getTime();
  if (!(f > i)) f = i + (inicio.isDate ? 24 * 3600e3 : 0);
  return {
    id: `${agenda}:${texto(c, 'uid')}:${i}`,
    titulo: texto(c, 'summary') || 'Sem título',
    inicio: i, fim: f, diaInteiro: inicio.isDate,
    local: texto(c, 'location'),
    link: linkDa(c),
    agenda,
    descricao: texto(c, 'description').slice(0, 1000),
  };
}

/** Reuniões do arquivo .ics que acontecem entre `de` e `ate` (inclusive as que já começaram), em ordem. */
export function reunioesDoIcs(ics: string, agenda: string, de: number, ate: number): Reuniao[] {
  const raiz = new ICAL.Component(ICAL.parse(ics));
  // os horários com TZID usam os fusos descritos no próprio arquivo (o Outlook usa nomes do Windows)
  for (const fuso of raiz.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(fuso);
  const saida: Reuniao[] = [];
  const dentro = (r: Reuniao) => r.fim > de && r.inicio < ate;
  for (const c of raiz.getAllSubcomponents('vevent')) {
    // ocorrência alterada de uma série: entra pela série, no lugar da original
    if (c.hasProperty('recurrence-id')) continue;
    const ev = new ICAL.Event(c);
    if (!ev.isRecurring()) {
      if (cancelada(c) || !ev.startDate) continue;
      const r = montar(c, ev.startDate, ev.endDate ?? ev.startDate, agenda);
      if (dentro(r)) saida.push(r);
      continue;
    }
    const it = ev.iterator();
    for (let n = 0, prox = it.next(); prox && n < MAX_OCORRENCIAS; n++, prox = it.next()) {
      const o = ev.getOccurrenceDetails(prox);
      if (o.startDate.toJSDate().getTime() >= ate && prox.toJSDate().getTime() >= ate) break;
      const comp = o.item.component;
      if (cancelada(comp)) continue;
      const r = montar(comp, o.startDate, o.endDate, agenda);
      if (dentro(r)) saida.push(r);
    }
  }
  return saida.sort((a, b) => a.inicio - b.inicio || a.titulo.localeCompare(b.titulo));
}
