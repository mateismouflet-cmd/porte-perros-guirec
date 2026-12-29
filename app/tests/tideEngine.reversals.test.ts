import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { calculateTideReversals, type TideEvent } from '../src/lib/tideEngine.ts';

const previousTz = process.env.TZ;
process.env.TZ = 'Europe/Paris';

const parisDateTime = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatParis(date: Date): string {
  return parisDateTime.format(date);
}

before(() => {
  process.env.TZ = 'Europe/Paris';
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'Europe/Paris');
  assert.equal(new Date('2027-03-27T20:30:00Z').getTimezoneOffset(), -60);
  assert.equal(new Date('2027-03-28T01:30:00Z').getTimezoneOffset(), -120);
});

after(() => {
  if (previousTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = previousTz;
  }
});

test('passage à l’heure d’été (28/03/2027) : fin_jusant reste 5 h physiques (300 min) avant la PM', () => {
  // Cas exact du ticket CRO-358 : PM à 03:30 CEST (01:30 UTC).
  // 5 h physiques avant = 21:30 CET la veille (20:30 UTC), pas 22:30 CET.
  const pmTime = new Date('2027-03-28T01:30:00Z');
  const events: TideEvent[] = [
    { time: pmTime, type: 'PM', height: 9.1 },
    { time: new Date('2027-03-27T19:15:00Z'), type: 'BM', height: 2.3 },
  ];

  const reversalsOn27 = calculateTideReversals(events, new Date('2027-03-27T12:00:00Z'));
  assert.equal(reversalsOn27.length, 1);
  assert.equal(reversalsOn27[0].type, 'fin_jusant');
  assert.equal(reversalsOn27[0].time.toISOString(), '2027-03-27T20:30:00.000Z');
  assert.equal(formatParis(reversalsOn27[0].time), '27/03/2027 21:30');
  assert.equal((pmTime.getTime() - reversalsOn27[0].time.getTime()) / 60_000, 300);
  assert.equal(reversalsOn27[0].referencePmTime.toISOString(), pmTime.toISOString());

  const reversalsOn28 = calculateTideReversals(events, new Date('2027-03-28T12:00:00Z'));
  assert.equal(reversalsOn28.length, 1);
  assert.equal(reversalsOn28[0].type, 'fin_flot');
  assert.equal(reversalsOn28[0].time.toISOString(), '2027-03-28T03:00:00.000Z');
  assert.equal(formatParis(reversalsOn28[0].time), '28/03/2027 05:00');
  assert.equal((reversalsOn28[0].time.getTime() - pmTime.getTime()) / 60_000, 90);
});

test('passage à l’heure d’été (28/03/2027) : fin_flot (+90 min) traversant le saut 02:00 -> 03:00 garde 90 min réelles', () => {
  // PM à 01:30 CET (00:30 UTC) ; +90 min physiques = 02:00 UTC = 04:00 CEST.
  const pmTime = new Date('2027-03-28T00:30:00Z');
  const events: TideEvent[] = [{ time: pmTime, type: 'PM', height: 8.8 }];

  const reversals = calculateTideReversals(events, new Date('2027-03-28T12:00:00Z'));
  const endFlood = reversals.find((r) => r.type === 'fin_flot');
  assert.ok(endFlood, 'fin_flot doit tomber le 28/03/2027');
  assert.equal(endFlood.time.toISOString(), '2027-03-28T02:00:00.000Z');
  assert.equal(formatParis(endFlood.time), '28/03/2027 04:00');
  assert.equal((endFlood.time.getTime() - pmTime.getTime()) / 60_000, 90);
});

test('passage à l’heure d’hiver (25/10/2026) : fin_jusant (-5 h) et fin_flot (+90 min) gardent leurs durées réelles', () => {
  // 1) fin_jusant traversant le recul d’heure : PM à 04:30 CET (03:30 UTC).
  // 5 h physiques avant = 22:30 UTC le 24/10 = 00:30 CEST le 25/10 (même jour civil).
  const pmAfterShift = new Date('2026-10-25T03:30:00Z');
  const ebbReversals = calculateTideReversals(
    [{ time: pmAfterShift, type: 'PM', height: 9.0 }],
    new Date('2026-10-25T12:00:00Z')
  );
  const endEbb = ebbReversals.find((r) => r.type === 'fin_jusant');
  assert.ok(endEbb, 'fin_jusant doit rester le 25/10/2026 à 00:30 CEST');
  assert.equal(endEbb.time.toISOString(), '2026-10-24T22:30:00.000Z');
  assert.equal(formatParis(endEbb.time), '25/10/2026 00:30');
  assert.equal((pmAfterShift.getTime() - endEbb.time.getTime()) / 60_000, 300);

  // 2) fin_flot traversant le recul d’heure : PM à 02:30 CEST (00:30 UTC).
  // +90 min physiques = 02:00 UTC = 03:00 CET (et non 04:00 CET).
  const pmBeforeShift = new Date('2026-10-25T00:30:00Z');
  const floodReversals = calculateTideReversals(
    [{ time: pmBeforeShift, type: 'PM', height: 8.9 }],
    new Date('2026-10-25T12:00:00Z')
  );
  const endFlood = floodReversals.find((r) => r.type === 'fin_flot');
  assert.ok(endFlood, 'fin_flot doit tomber le 25/10/2026 à 03:00 CET');
  assert.equal(endFlood.time.toISOString(), '2026-10-25T02:00:00.000Z');
  assert.equal(formatParis(endFlood.time), '25/10/2026 03:00');
  assert.equal((endFlood.time.getTime() - pmBeforeShift.getTime()) / 60_000, 90);
});

test('date ordinaire sans changement d’heure (15/06/2026) : résultats inchangés', () => {
  // PM à 12:00 CEST (10:00 UTC) : fin_jusant à 07:00 CEST, fin_flot à 13:30 CEST.
  const pmTime = new Date('2026-06-15T10:00:00Z');
  const events: TideEvent[] = [
    { time: new Date('2026-06-15T04:00:00Z'), type: 'BM', height: 2.1 },
    { time: pmTime, type: 'PM', height: 8.7 },
  ];

  const reversals = calculateTideReversals(events, new Date('2026-06-15T12:00:00Z'));
  assert.equal(reversals.length, 2);

  assert.equal(reversals[0].type, 'fin_jusant');
  assert.equal(reversals[0].time.toISOString(), '2026-06-15T05:00:00.000Z');
  assert.equal(formatParis(reversals[0].time), '15/06/2026 07:00');
  assert.equal((pmTime.getTime() - reversals[0].time.getTime()) / 60_000, 300);

  assert.equal(reversals[1].type, 'fin_flot');
  assert.equal(reversals[1].time.toISOString(), '2026-06-15T11:30:00.000Z');
  assert.equal(formatParis(reversals[1].time), '15/06/2026 13:30');
  assert.equal((reversals[1].time.getTime() - pmTime.getTime()) / 60_000, 90);
});
