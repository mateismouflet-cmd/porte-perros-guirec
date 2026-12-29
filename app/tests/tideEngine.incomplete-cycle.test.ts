import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  calculateWindows,
  getCurveHeight,
  getInterpolatedHeight,
  getTideDataForDate,
  type TideEvent,
} from '../src/lib/tideEngine.ts';

const previousTz = process.env.TZ;
const originalFetch = globalThis.fetch;
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'localStorage'
);

process.env.TZ = 'Europe/Paris';

before(() => {
  process.env.TZ = 'Europe/Paris';
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'Europe/Paris');
});

after(() => {
  globalThis.fetch = originalFetch;
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
  } else {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  if (previousTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = previousTz;
  }
});

function setupMockOpenMeteoNullableSeries(
  series: Array<{ utcMs: number; mslHeight: number | null }>
) {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });

  const heightBySec = new Map<number, number | null>(
    series.map((p) => [Math.floor(p.utcMs / 1000), p.mslHeight])
  );

  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.startsWith('/api/shom')) {
      return new Response('', { status: 503 });
    }
    if (url.hostname === 'marine-api.open-meteo.com') {
      const startDate = url.searchParams.get('start_date')!;
      const endDate = url.searchParams.get('end_date')!;
      // Janvier : CET (UTC+1).
      const startUtcMs = Date.parse(`${startDate}T00:00:00Z`) - 3600_000;
      const endUtcMs = Date.parse(`${endDate}T23:00:00Z`) - 3600_000;

      const time: number[] = [];
      const sea_level_height_msl: (number | null)[] = [];
      for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
        const sec = Math.floor(ms / 1000);
        assert.ok(
          heightBySec.has(sec),
          `point manquant dans le jeu de test pour ${new Date(ms).toISOString()}`
        );
        time.push(sec);
        sea_level_height_msl.push(heightBySec.get(sec)!);
      }

      return Response.json({
        utc_offset_seconds: 3600,
        timezone: 'Europe/Paris',
        hourly_units: { time: 'unixtime', sea_level_height_msl: 'm' },
        hourly: { time, sea_level_height_msl },
      });
    }
    return new Response('', { status: 503 });
  };
}

test('série du ticket CRO-372 (PM manquante entre deux BM) : intervalle non couvert, ni saut à 8,3 m ni fausse ouverture de 18 h', () => {
  const events: TideEvent[] = [
    { time: new Date('2027-01-14T23:00:00Z'), type: 'PM', height: 8.3 },
    { time: new Date('2027-01-15T05:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T17:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T23:00:00Z'), type: 'PM', height: 8.3 },
  ];

  // Demi-cycle descendant couvert [23:00Z, 05:00Z]
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-14T23:00:00Z')), 8.3);
  assert.ok(
    Math.abs((getInterpolatedHeight(events, new Date('2027-01-15T02:00:00Z')) ?? NaN) - 5.9) <
      1e-9
  );
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T05:00:00Z')), 3.5);

  // Intervalle incomplet ]05:00Z, 17:00Z[ (BM -> BM) : aucune hauteur inventée
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T05:05:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T11:00:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T16:55:00Z')), null);

  // Demi-cycle montant couvert [17:00Z, 23:00Z]
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T17:00:00Z')), 3.5);
  assert.ok(
    Math.abs((getInterpolatedHeight(events, new Date('2027-01-15T20:00:00Z')) ?? NaN) - 5.9) <
      1e-9
  );
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T23:00:00Z')), 8.3);

  // Hors bornes et série trop courte : non couverts
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-14T22:00:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-16T00:00:00Z')), null);
  assert.equal(getInterpolatedHeight(events.slice(0, 1), new Date('2027-01-14T23:00:00Z')), null);

  // Aucune fausse ouverture de porte (ni 05:03:57Z -> 23:00:00Z, ni cycle tronqué en bord droit)
  assert.deepEqual(calculateWindows(events), []);

  // Avec la BM suivante ajoutée, seul le cycle complet autour de PM 23:00Z ouvre la porte
  const withClosingBm: TideEvent[] = [
    ...events,
    { time: new Date('2027-01-16T05:00:00Z'), type: 'BM', height: 3.5 },
  ];
  const windows = calculateWindows(withClosingBm);
  assert.equal(windows.length, 1);
  assert.ok(
    windows[0].openTime.getTime() > Date.parse('2027-01-15T20:00:00Z') &&
      windows[0].openTime.getTime() < Date.parse('2027-01-15T23:00:00Z'),
    `ouverture attendue sur la montée du soir, reçue : ${windows[0].openTime.toISOString()}`
  );
  assert.ok(
    windows[0].closeTime.getTime() > Date.parse('2027-01-15T23:00:00Z') &&
      windows[0].closeTime.getTime() < Date.parse('2027-01-16T02:00:00Z'),
    `fermeture attendue sur la descente suivante, reçue : ${windows[0].closeTime.toISOString()}`
  );
});

test('BM manquante entre deux PM : ni hauteur inventée, ni fermeture sautant par-dessus le trou', () => {
  const events: TideEvent[] = [
    { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T06:00:00Z'), type: 'PM', height: 8.3 },
    { time: new Date('2027-01-15T18:00:00Z'), type: 'PM', height: 8.3 },
    { time: new Date('2027-01-16T00:00:00Z'), type: 'BM', height: 3.5 },
  ];

  // Intervalle PM -> PM non couvert
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T06:05:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T12:00:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-15T17:55:00Z')), null);

  // PM 06:00Z (8,3 m) n'a pas de descente couverte, et PM 18:00Z n'a pas de montée couverte :
  // aucune fenêtre fictive ne doit être fabriquée.
  assert.deepEqual(calculateWindows(events), []);

  // Si la première PM est <= 7,60 m, sa fermeture se fait à la PM (sans besoin de descente)
  // tandis que la seconde PM (sans montée) reste ignorée.
  const lowFirstPm: TideEvent[] = [
    { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T06:00:00Z'), type: 'PM', height: 7.5 },
    { time: new Date('2027-01-15T18:00:00Z'), type: 'PM', height: 8.3 },
    { time: new Date('2027-01-16T00:00:00Z'), type: 'BM', height: 3.5 },
  ];
  const lowPmWindows = calculateWindows(lowFirstPm);
  assert.equal(lowPmWindows.length, 1);
  assert.equal(lowPmWindows[0].closeTime.getTime(), Date.parse('2027-01-15T06:00:00Z'));
});

test('Open-Meteo avec trou au sommet de la PM de midi : courbe interrompue, aucune ouverture fictive et hauteur courante null dans le trou', async (t) => {
  // Même scénario que CRO-370 (trou de 2 h au sommet de la PM du 15/01 à 12:00 CET) :
  // PM 00:00 CET (8,3 m), BM 06:00 CET (3,5 m), [PM 12:00 absente], BM 18:00 CET (3,5 m), PM 16/01 00:00 CET (8,3 m).
  const startUtcMs = Date.UTC(2027, 0, 13, 23, 0, 0); // 14/01 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 16, 22, 0, 0);   // 16/01 23:00 CET
  const peakUtcMs = Date.UTC(2027, 0, 15, 11, 0, 0);  // 15/01 12:00 CET

  const overrides = new Map<number, number | null>([
    [Date.UTC(2027, 0, 15, 9, 0, 0), 1.1],  // 10:00 CET -> 7,0 m
    [Date.UTC(2027, 0, 15, 10, 0, 0), 2.1], // 11:00 CET -> 8,0 m
    [Date.UTC(2027, 0, 15, 11, 0, 0), null], // 12:00 CET -> trou
    [Date.UTC(2027, 0, 15, 12, 0, 0), null], // 13:00 CET -> trou
    [Date.UTC(2027, 0, 15, 13, 0, 0), 2.1], // 14:00 CET -> 8,0 m
    [Date.UTC(2027, 0, 15, 14, 0, 0), 1.1], // 15:00 CET -> 7,0 m
  ]);

  const series: Array<{ utcMs: number; mslHeight: number | null }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    if (overrides.has(ms)) {
      series.push({ utcMs: ms, mslHeight: overrides.get(ms)! });
    } else {
      const hoursFromPeak = (ms - peakUtcMs) / 3600_000;
      const h = Math.round(2.4 * Math.cos((hoursFromPeak * Math.PI) / 6) * 100) / 100;
      series.push({ utcMs: ms, mslHeight: h });
    }
  }
  setupMockOpenMeteoNullableSeries(series);

  // Simule l'instant courant en plein milieu de l'intervalle non couvert (15/01 12:00 CET).
  t.mock.timers.enable({ apis: ['Date'], now: peakUtcMs });

  const jan15 = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15.source, 'openmeteo');
  assert.equal(jan15.currentHeight, null);
  assert.equal(jan15.isOpen, false);

  const bmMorningMs = Date.UTC(2027, 0, 15, 5, 0, 0);  // 06:00 CET
  const bmEveningMs = Date.UTC(2027, 0, 15, 17, 0, 0); // 18:00 CET

  // Aucun point de courbe fabriqué dans le trou ]06:00 CET, 18:00 CET[
  const pointsInGap = jan15.curve.filter(
    (p) => p.time.getTime() > bmMorningMs && p.time.getTime() < bmEveningMs
  );
  assert.deepEqual(pointsInGap, []);

  // getCurveHeight ne relie pas linéairement les deux bords du trou
  assert.equal(
    getCurveHeight(jan15.curve, new Date(peakUtcMs), jan15.events),
    null
  );
  assert.ok(
    Math.abs((getCurveHeight(jan15.curve, new Date(bmMorningMs), jan15.events) ?? NaN) - 3.5) <
      1e-9
  );
  assert.ok(
    Math.abs((getCurveHeight(jan15.curve, new Date(bmEveningMs), jan15.events) ?? NaN) - 3.5) <
      1e-9
  );

  // Aucune ouverture fictive sur la plage non couverte [06:00 CET, 18:00 CET]
  const windowsTouchingGap = jan15.windows.filter(
    (w) => w.openTime.getTime() < bmEveningMs && w.closeTime.getTime() > bmMorningMs
  );
  assert.deepEqual(windowsTouchingGap, []);

  // Les deux vraies fenêtres complètes de la nuit (autour de 00:00 et 24:00 CET) sont conservées
  assert.equal(jan15.windows.length, 2);
  assert.ok(jan15.windows[0].closeTime.getTime() < bmMorningMs);
  assert.ok(jan15.windows[1].openTime.getTime() > bmEveningMs);
});

test('trou effaçant une PM et la BM voisine (CRO-377, écart ~19 h entre extrema alternés) : aucune hauteur ni ouverture inventée', async (t) => {
  // Cas direct : BM -> PM distants de 19 h (types alternés, mais cycle incomplet)
  const events: TideEvent[] = [
    { time: new Date('2027-01-01T06:00:00Z'), type: 'BM', height: 2.5 },
    { time: new Date('2027-01-02T01:00:00Z'), type: 'PM', height: 8.1 },
    { time: new Date('2027-01-02T07:15:00Z'), type: 'BM', height: 2.5 },
  ];

  assert.equal(getInterpolatedHeight(events, new Date('2027-01-01T06:00:00Z')), 2.5);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-01T21:41:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-02T00:00:00Z')), null);
  assert.equal(getInterpolatedHeight(events, new Date('2027-01-02T01:00:00Z')), 8.1);
  assert.deepEqual(calculateWindows(events), []);

  // Scénario Open-Meteo du 01/01/2027 avec 5 heures null (14:00 -> 18:00 CET)
  // qui effacent la PM (~13:15 CET) et la BM voisine (~19:30 CET), laissant
  // BM 07:00 CET suivie de PM 02/01 ~01:45 CET (~18h45 d'écart).
  const startUtcMs = Date.UTC(2026, 11, 30, 23, 0, 0); // 31/12/2026 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 3, 22, 0, 0);     // 03/01/2027 23:00 CET
  const pmRefUtcMs = Date.UTC(2027, 0, 1, 12, 15, 0);  // 01/01/2027 13:15 CET
  const periodHours = 12.42;

  const fullSeries: Array<{ utcMs: number; mslHeight: number | null }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    const hoursFromPm = (ms - pmRefUtcMs) / 3600_000;
    const h = Math.round(2.4 * Math.cos((2 * Math.PI * hoursFromPm) / periodHours) * 100) / 100;
    fullSeries.push({ utcMs: ms, mslHeight: h });
  }

  setupMockOpenMeteoNullableSeries(fullSeries);
  const fullJan1 = await getTideDataForDate(new Date(2027, 0, 1, 12));
  const fullJan2 = await getTideDataForDate(new Date(2027, 0, 2, 12));
  assert.equal(fullJan1.source, 'openmeteo');
  assert.equal(fullJan2.source, 'openmeteo');

  // La série complète a une ouverture nocturne démarrant tôt le 02/01 (après 23:30 CET le 01/01)
  const realNightWindow = fullJan2.windows.find(
    (w) => w.openTime.getTime() < Date.UTC(2027, 0, 2, 4, 0, 0)
  );
  assert.ok(realNightWindow, 'la série complète doit contenir la plage nocturne du 02/01');

  // Mise à null de 14:00 à 18:00 CET le 01/01/2027 (13:00 à 17:00 UTC)
  const gappedSeries = fullSeries.map((p) =>
    p.utcMs >= Date.UTC(2027, 0, 1, 13, 0, 0) && p.utcMs <= Date.UTC(2027, 0, 1, 17, 0, 0)
      ? { ...p, mslHeight: null }
      : p
  );
  setupMockOpenMeteoNullableSeries(gappedSeries);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1, 21, 30, 0) }); // 01/01 22:30 CET

  const gappedJan1 = await getTideDataForDate(new Date(2027, 0, 1, 12));
  const gappedJan2 = await getTideDataForDate(new Date(2027, 0, 2, 12));
  assert.equal(gappedJan1.source, 'openmeteo');
  assert.equal(gappedJan1.currentHeight, null);
  assert.equal(gappedJan1.isOpen, false);

  // Aucune ouverture inventée en soirée du 01/01 ni sur le cycle incomplet du 02/01 matin
  const eveningInvented = gappedJan1.windows.filter(
    (w) => w.openTime.getTime() >= Date.UTC(2027, 0, 1, 12, 0, 0)
  );
  assert.deepEqual(eveningInvented, []);
  const nightInvented = gappedJan2.windows.filter(
    (w) => w.openTime.getTime() < Date.UTC(2027, 0, 2, 4, 0, 0)
  );
  assert.deepEqual(nightInvented, []);

  // Le cycle complet suivant (02/01 après-midi) reste bien présent
  const afternoonJan2 = gappedJan2.windows.filter(
    (w) => w.openTime.getTime() >= Date.UTC(2027, 0, 2, 10, 0, 0)
  );
  assert.equal(afternoonJan2.length, 1);
});

test('journée entière absente dans Open-Meteo (cas QA CRO-374) : aucune ouverture ni hauteur inventée', async (t) => {
  // 28/12/2026 au 01/01/2027 avec la journée entière du 29/12 mise à null
  const startUtcMs = Date.UTC(2026, 11, 27, 23, 0, 0); // 28/12 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 1, 22, 0, 0);     // 01/01 23:00 CET
  const pmRefUtcMs = Date.UTC(2026, 11, 28, 10, 0, 0); // 28/12 11:00 CET

  const series: Array<{ utcMs: number; mslHeight: number | null }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    const isDec29Cet =
      ms >= Date.UTC(2026, 11, 28, 23, 0, 0) && ms <= Date.UTC(2026, 11, 29, 22, 0, 0);
    if (isDec29Cet) {
      series.push({ utcMs: ms, mslHeight: null });
    } else {
      const hoursFromPm = (ms - pmRefUtcMs) / 3600_000;
      const h = Math.round(2.4 * Math.cos((2 * Math.PI * hoursFromPm) / 12.42) * 100) / 100;
      series.push({ utcMs: ms, mslHeight: h });
    }
  }

  setupMockOpenMeteoNullableSeries(series);
  // Instant courant le 29/12/2026 à 10:00 CET (09:00 UTC)
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 29, 9, 0, 0) });

  const dec29 = await getTideDataForDate(new Date(2026, 11, 29, 10));
  assert.equal(dec29.source, 'openmeteo');
  assert.equal(dec29.dayIncomplete, true);
  assert.equal(dec29.stateUncertain, true);
  assert.equal(dec29.nextWindowUncertain, true);
  assert.equal(dec29.coefficient, null);
  assert.deepEqual(dec29.events, []);
  assert.deepEqual(dec29.curve, []);
  assert.deepEqual(dec29.windows, []);
  assert.equal(dec29.currentHeight, null);
  assert.equal(dec29.isOpen, false);
});

test('balayage de trous Open-Meteo de 1 à 20 h : aucune ouverture inventée en dehors des plages réelles', async () => {
  const startUtcMs = Date.UTC(2027, 0, 10, 23, 0, 0); // 11/01 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 14, 22, 0, 0);   // 14/01 23:00 CET
  const pmRefUtcMs = Date.UTC(2027, 0, 12, 11, 15, 0);

  const fullSeries: Array<{ utcMs: number; mslHeight: number | null }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    const hoursFromPm = (ms - pmRefUtcMs) / 3600_000;
    const h = Math.round(2.4 * Math.cos((2 * Math.PI * hoursFromPm) / 12.42) * 100) / 100;
    fullSeries.push({ utcMs: ms, mslHeight: h });
  }

  setupMockOpenMeteoNullableSeries(fullSeries);
  const refJan12 = await getTideDataForDate(new Date(2027, 0, 12, 12));
  const refJan13 = await getTideDataForDate(new Date(2027, 0, 13, 12));
  const refWindows = [...refJan12.windows, ...refJan13.windows];

  const holeOriginUtcMs = Date.UTC(2027, 0, 12, 0, 0, 0);
  for (let offsetHours = 0; offsetHours < 13; offsetHours += 2) {
    for (let gapHours = 1; gapHours <= 20; gapHours++) {
      const gapStart = holeOriginUtcMs + offsetHours * 3600_000;
      const gapEnd = gapStart + (gapHours - 1) * 3600_000;
      const gapped = fullSeries.map((p) =>
        p.utcMs >= gapStart && p.utcMs <= gapEnd ? { ...p, mslHeight: null } : p
      );
      setupMockOpenMeteoNullableSeries(gapped);
      const day12 = await getTideDataForDate(new Date(2027, 0, 12, 12));
      const day13 = await getTideDataForDate(new Date(2027, 0, 13, 12));
      for (const w of [...day12.windows, ...day13.windows]) {
        const matchesReference = refWindows.some(
          (ref) =>
            Math.abs(w.openTime.getTime() - ref.openTime.getTime()) <= 5 * 60_000 &&
            Math.abs(w.closeTime.getTime() - ref.closeTime.getTime()) <= 5 * 60_000
        );
        assert.ok(
          matchesReference,
          `ouverture inventée (offset=${offsetHours}h, trou=${gapHours}h) : ${w.openTime.toISOString()} -> ${w.closeTime.toISOString()}`
        );
      }
    }
  }
});

test('PM à moins de 1 mm au-dessus de 7,60 m ou 8,00 m sur un cycle complet (CRO-377) : plage conservée pour tous les décalages', () => {
  // Reproduction CRO-377 : BM 00:00 (3,5 m), PM 06:00 à 06:04 (7,6001 m, coef 50), BM 12:24 (3,5 m)
  for (let minute = 0; minute <= 4; minute++) {
    const pmTime = new Date(Date.UTC(2027, 0, 15, 6, minute, 0));
    const events: TideEvent[] = [
      { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
      { time: pmTime, type: 'PM', height: 7.6001, coefficient: 50 },
      { time: new Date('2027-01-15T12:24:00Z'), type: 'BM', height: 3.5 },
    ];
    const windows = calculateWindows(events);
    assert.equal(
      windows.length,
      1,
      `la plage doit être conservée pour PM 06:0${minute} (7,6001 m, coef 50)`
    );
    assert.ok(
      Math.abs(windows[0].closeTime.getTime() - pmTime.getTime()) <= 2 * 60_000,
      `fermeture attendue près de la PM pour 06:0${minute}, reçue : ${windows[0].closeTime.toISOString()}`
    );
  }

  // Même cas avec coef >= 70 et PM juste au-dessus de 8,00 m
  for (let minute = 0; minute <= 4; minute++) {
    const pmTime = new Date(Date.UTC(2027, 0, 15, 6, minute, 0));
    const events: TideEvent[] = [
      { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
      { time: pmTime, type: 'PM', height: 8.0001, coefficient: 75 },
      { time: new Date('2027-01-15T12:24:00Z'), type: 'BM', height: 3.5 },
    ];
    const windows = calculateWindows(events);
    assert.equal(
      windows.length,
      1,
      `la plage doit être conservée pour PM 06:0${minute} (8,0001 m, coef 75)`
    );
  }

  // Avec un second cycle derrière, la fermeture du premier cycle reste à sa PM (pas de fuite sur la PM suivante)
  const twoCycles: TideEvent[] = [
    { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T06:02:00Z'), type: 'PM', height: 7.6001, coefficient: 50 },
    { time: new Date('2027-01-15T12:24:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T18:30:00Z'), type: 'PM', height: 8.5, coefficient: 50 },
    { time: new Date('2027-01-16T00:45:00Z'), type: 'BM', height: 3.5 },
  ];
  const twoWindows = calculateWindows(twoCycles);
  assert.equal(twoWindows.length, 2);
  assert.equal(twoWindows[0].closeTime.getTime(), Date.parse('2027-01-15T06:02:00Z'));
  assert.ok(twoWindows[1].openTime.getTime() > Date.parse('2027-01-15T15:00:00Z'));

  // Sans descente couverte (bord droit ou trou après la PM), le cycle reste incomplet : aucune plage
  const rightEdge: TideEvent[] = [
    { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T06:02:00Z'), type: 'PM', height: 7.6001, coefficient: 50 },
  ];
  assert.deepEqual(calculateWindows(rightEdge), []);

  const gappedAfterPm: TideEvent[] = [
    { time: new Date('2027-01-15T00:00:00Z'), type: 'BM', height: 3.5 },
    { time: new Date('2027-01-15T06:02:00Z'), type: 'PM', height: 7.6001, coefficient: 50 },
    { time: new Date('2027-01-15T18:24:00Z'), type: 'PM', height: 8.3, coefficient: 50 },
    { time: new Date('2027-01-16T00:45:00Z'), type: 'BM', height: 3.5 },
  ];
  assert.deepEqual(calculateWindows(gappedAfterPm), []);
});

test('CRO-381 : distinguer jour, état à 00:30 et prochaine ouverture', async (t) => {
  const midnight = new Date(2027, 0, 4).getTime();
  const hour = 3600_000;
  t.mock.timers.enable({ apis: ['Date'], now: midnight + hour / 2 });

  // PM à 23 h la veille puis 11 h et 23 h. BM à 5 h et 17 h.
  async function forecast(missing: number[], day = 0, amplitude = 2.4, futureDays = 1) {
    const series = Array.from({ length: (futureDays + 2) * 24 }, (_, index) => {
      const h = (day - 1) * 24 + index;
      return {
        utcMs: midnight + h * hour,
        mslHeight: missing.includes(h) ? null : amplitude * Math.cos((h + 1) * Math.PI / 6),
      };
    });
    setupMockOpenMeteoNullableSeries(series);
    const data = await getTideDataForDate(new Date(2027, 0, 4 + day), 'auto', futureDays);
    assert.equal(data.source, 'openmeteo');
    return data;
  }

  for (let day = 0; day < 7; day++) {
    t.mock.timers.setTime(midnight + day * 24 * hour + hour / 2);
    const data = await forecast([], day);
    assert.equal(data.dayIncomplete, false);
    assert.equal(data.stateUncertain, false);
    assert.equal(data.nextWindowUncertain, false);
  }

  t.mock.timers.setTime(midnight + hour / 2);
  const rising = await forecast([8]);
  assert.equal(rising.dayIncomplete, false);
  assert.equal(rising.stateUncertain, false);
  assert.equal(rising.nextWindowUncertain, false);

  const laterGap = await forecast([59], 0, 2.4, 3);
  assert.ok(laterGap.nextWindow && laterGap.nextWindow.openTime.getTime() < midnight + 48 * hour);
  assert.equal(laterGap.nextWindowUncertain, false);
  assert.equal(laterGap.dayIncomplete, false);

  const missingBM = await forecast([-7]);
  assert.ok(missingBM.dayIncomplete && missingBM.stateUncertain);
  assert.equal(missingBM.isOpen, false);
  assert.equal(missingBM.nextWindowUncertain, false);
  assert.ok(missingBM.windows.length > 0);

  const missingPM = await forecast([11]);
  assert.ok(missingPM.dayIncomplete && missingPM.nextWindowUncertain);
  assert.equal(missingPM.stateUncertain, true);
  const closed = await forecast([], 0, 1);
  assert.equal(closed.windows.length, 0);
  assert.equal(closed.dayIncomplete, false);
  assert.equal(closed.nextWindowUncertain, false);
  assert.equal((await forecast([11], 0, 1)).nextWindowUncertain, true);

  const edge = await forecast(Array.from({ length: 23 }, (_, i) => i - 24));
  assert.ok(edge.dayIncomplete && edge.stateUncertain);

  t.mock.timers.setTime(midnight + 10 * hour + hour / 2);
  const knownOpen = await forecast([17], 0, 1.6);
  assert.equal(knownOpen.isOpen, true);
  assert.equal(knownOpen.stateUncertain, false);
});
