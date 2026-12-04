import { describe, expect, it } from 'vitest';
import { momento, porDia, projetoDaReuniao, reunioesDoGoogle, type EventoGoogle, type Reuniao } from './agenda';
import type { Projeto } from './tipos';
import { reunioesDoIcs } from './ics';

// no formato que o Google Agenda exporta (fuso descrito no próprio arquivo)
const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Google Inc//Google Calendar 70.9054//EN
BEGIN:VTIMEZONE
TZID:America/Sao_Paulo
X-LIC-LOCATION:America/Sao_Paulo
BEGIN:STANDARD
TZOFFSETFROM:-0300
TZOFFSETTO:-0300
TZNAME:-03
DTSTART:19700101T000000
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:unica@google.com
DTSTART;TZID=America/Sao_Paulo:20261117T100000
DTEND;TZID=America/Sao_Paulo:20261117T110000
SUMMARY:Alinhamento do portal
X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij
END:VEVENT
BEGIN:VEVENT
UID:semanal@google.com
DTSTART;TZID=America/Sao_Paulo:20261005T090000
DTEND;TZID=America/Sao_Paulo:20261005T093000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=America/Sao_Paulo:20261123T090000
SUMMARY:Planejamento
END:VEVENT
BEGIN:VEVENT
UID:semanal@google.com
RECURRENCE-ID;TZID=America/Sao_Paulo:20261130T090000
DTSTART;TZID=America/Sao_Paulo:20261130T140000
DTEND;TZID=America/Sao_Paulo:20261130T143000
SUMMARY:Planejamento (remarcado)
END:VEVENT
BEGIN:VEVENT
UID:dia@google.com
DTSTART;VALUE=DATE:20261118
DTEND;VALUE=DATE:20261119
SUMMARY:Feriado da empresa
END:VEVENT
BEGIN:VEVENT
UID:cancelada@google.com
DTSTART:20261117T150000Z
DTEND:20261117T160000Z
STATUS:CANCELLED
SUMMARY:Cancelada
END:VEVENT
BEGIN:VEVENT
UID:teams@outlook
DTSTART:20261119T180000Z
DTEND:20261119T190000Z
SUMMARY:Revisão com o cliente
LOCATION:Microsoft Teams Meeting
DESCRIPTION:Entrar: https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=abc\\nObrigado
END:VEVENT
BEGIN:VEVENT
UID:antiga@google.com
DTSTART:20250101T120000Z
DTEND:20250101T130000Z
SUMMARY:Antiga
END:VEVENT
END:VCALENDAR`;

const DE = Date.parse('2026-11-16T03:00:00Z'); // 16/11, 0 h em São Paulo
const ATE = DE + 21 * 24 * 3600e3;
const ler = () => reunioesDoIcs(ICS, 'trabalho', DE, ATE);
const iso = (r: Reuniao) => new Date(r.inicio).toISOString();

describe('agenda pelo link iCal', () => {
  it('lê as reuniões do período em ordem, no fuso do arquivo', () => {
    expect(ler().map((r) => [r.titulo, iso(r)])).toEqual([
      ['Planejamento', '2026-11-16T12:00:00.000Z'],
      ['Alinhamento do portal', '2026-11-17T13:00:00.000Z'],
      ['Feriado da empresa', new Date(2026, 10, 18).toISOString()],
      ['Revisão com o cliente', '2026-11-19T18:00:00.000Z'],
      ['Planejamento (remarcado)', '2026-11-30T17:00:00.000Z'],
    ]);
  });

  it('reunião que se repete respeita a data excluída e a ocorrência remarcada', () => {
    const plan = ler().filter((r) => r.titulo.startsWith('Planejamento'));
    expect(plan.map(iso)).toEqual(['2026-11-16T12:00:00.000Z', '2026-11-30T17:00:00.000Z']);
  });

  it('cancelada e fora do período ficam de fora', () => {
    const titulos = ler().map((r) => r.titulo);
    expect(titulos).not.toContain('Cancelada');
    expect(titulos).not.toContain('Antiga');
  });

  it('acha o link da chamada (Meet e Teams)', () => {
    const r = ler();
    expect(r.find((x) => x.titulo === 'Alinhamento do portal')!.link).toBe('https://meet.google.com/abc-defg-hij');
    expect(r.find((x) => x.titulo === 'Revisão com o cliente')!.link).toBe('https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=abc');
    expect(r.find((x) => x.titulo === 'Planejamento')!.link).toBeNull();
  });

  it('dia inteiro é marcado', () => {
    expect(ler().find((x) => x.titulo === 'Feriado da empresa')!.diaInteiro).toBe(true);
  });

  it('momento: agora, logo (15 min), depois e passou', () => {
    const r = ler().find((x) => x.titulo === 'Alinhamento do portal')!;
    expect(momento(r, r.inicio - 20 * 60e3)).toBe('depois');
    expect(momento(r, r.inicio - 10 * 60e3)).toBe('logo');
    expect(momento(r, r.inicio + 60e3)).toBe('agora');
    expect(momento(r, r.fim)).toBe('passou');
  });

  it('agrupa por dia: hoje, amanhã e os seguintes', () => {
    const t = Date.parse('2026-11-16T13:00:00Z');
    const dias = porDia(ler(), t);
    expect(dias.map((d) => d.rotulo).slice(0, 2)).toEqual(['Hoje', 'Amanhã']);
    expect(dias[0].reunioes.map((r) => r.titulo)).toEqual(['Planejamento']);
    expect(dias[2].rotulo).toMatch(/^[A-ZÀ-Ú]/);
  });

  it('reuniões de agendas diferentes saem em ordem de horário', () => {
    const de = (agenda: string, h: number): Reuniao => ({ id: `${agenda}${h}`, titulo: `${agenda} ${h}h`, inicio: Date.parse(`2026-11-16T${h}:00:00Z`), fim: Date.parse(`2026-11-16T${h}:30:00Z`), diaInteiro: false, local: '', link: null, agenda });
    const t = Date.parse('2026-11-16T03:00:00Z');
    expect(porDia([de('trabalho', 15), de('trabalho', 18), de('pessoal', 12)], t)[0].reunioes.map((r) => r.titulo)).toEqual(['pessoal 12h', 'trabalho 15h', 'trabalho 18h']);
  });
});

describe('projeto da reunião', () => {
  const P = (id: string, nome: string, curto: string, sigla: string, arquivado = false): Projeto => ({ id, nome, curto, sigla, cor: '#000000', tinta: '#ffffff', ...(arquivado ? { arquivado } : {}) });
  const projetos = [P('pay', 'Pagamentos', 'Pagamentos', 'PAY'), P('app', 'App Mobile', 'Mobile', 'APP'), P('folha', 'Portal da Folha', 'Folha', 'PF'), P('velho', 'Legado', 'Legado', 'LG', true)];
  const itens = [{ id: 'PF-14', projeto: 'folha' }, { id: 'PAY-212', projeto: 'pay' }];
  const de = (titulo: string, descricao = '') => projetoDaReuniao({ titulo, descricao }, projetos, itens);

  it('pelo nome, sem ligar para acento e maiúscula', () => {
    expect(de('Daily de pagamentos')).toBe('pay');
    expect(de('Revisão do portal da folha')).toBe('folha');
  });

  it('o nome mais longo vence', () => {
    expect(de('Demo do App Mobile')).toBe('app');
  });

  it('pelo código de uma demanda, no título ou na descrição', () => {
    expect(de('Alinhamento', 'Pauta: PF-14 e cronograma')).toBe('folha');
    expect(de('Bug PAY-212 em produção')).toBe('pay');
  });

  it('pela sigla só quando escrita em maiúsculas', () => {
    expect(de('Refino APP')).toBe('app');
    expect(de('Instalar o app no celular')).toBeNull();
  });

  it('palavra inteira: parte de outra palavra não conta', () => {
    expect(de('Aplicativo novo')).toBeNull();
    expect(de('Folhagem do jardim')).toBeNull();
  });

  it('sem citação ou só de projeto arquivado: null', () => {
    expect(de('Planejamento da sprint')).toBeNull();
    expect(de('Migração do Legado')).toBeNull();
  });
});

describe('agenda pelo Google (botão)', () => {
  const ev = (e: Partial<EventoGoogle>): EventoGoogle => ({ id: 'e1', summary: 'Daily', start: { dateTime: '2026-12-04T09:00:00-03:00' }, end: { dateTime: '2026-12-04T09:15:00-03:00' }, ...e });

  it('converte horário, título, local e o link do Meet', () => {
    const [r] = reunioesDoGoogle([ev({ location: 'Sala 2', description: 'pauta', hangoutLink: 'https://meet.google.com/abc-defg-hij' })], 'g1');
    expect(r).toEqual({ id: 'g1:e1', titulo: 'Daily', inicio: Date.parse('2026-12-04T12:00:00Z'), fim: Date.parse('2026-12-04T12:15:00Z'), diaInteiro: false, local: 'Sala 2', link: 'https://meet.google.com/abc-defg-hij', agenda: 'g1', descricao: 'pauta' });
  });

  it('link do Teams ou Zoom: da conferência ou do texto', () => {
    const zoom = ev({ conferenceData: { entryPoints: [{ entryPointType: 'phone', uri: 'tel:+55' }, { entryPointType: 'video', uri: 'https://empresa.zoom.us/j/123' }] } });
    const teams = ev({ id: 'e2', description: 'Entrar: https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0 ' });
    expect(reunioesDoGoogle([zoom, teams], 'g1').map((r) => r.link)).toEqual(['https://empresa.zoom.us/j/123', 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0']);
  });

  it('dia inteiro: do começo do dia até o fim do último (data final do Google não entra)', () => {
    const [r] = reunioesDoGoogle([ev({ start: { date: '2026-12-24' }, end: { date: '2026-12-26' } })], 'g1');
    expect([r.inicio, r.fim, r.diaInteiro]).toEqual([new Date(2026, 11, 24).getTime(), new Date(2026, 11, 26).getTime(), true]);
  });

  it('fica de fora: cancelada, recusada por você e local de trabalho', () => {
    const fora = [
      ev({ id: 'c', status: 'cancelled' }),
      ev({ id: 'r', attendees: [{ self: true, responseStatus: 'declined' }] }),
      ev({ id: 'w', eventType: 'workingLocation' }),
    ];
    expect(reunioesDoGoogle([...fora, ev({ id: 'ok', attendees: [{ self: true, responseStatus: 'accepted' }] })], 'g1').map((r) => r.id)).toEqual(['g1:ok']);
  });

  it('sem título e sem horário', () => {
    expect(reunioesDoGoogle([ev({ summary: undefined }), ev({ id: 'x', start: {}, end: {} })], 'g1').map((r) => r.titulo)).toEqual(['Sem título']);
  });
});
