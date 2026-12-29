import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  detectPMBM,
  getTideDataForDate,
} from '../src/lib/tideEngine.ts';

const previousTz = process.env.TZ;
const originalFetch = globalThis.fetch;
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'localStorage'
);

process.env.TZ = 'Europe/Paris';

const parisHourMinute = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatParisHM(date: Date): string {
  return parisHourMinute.format(date);
}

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

/**
 * Configure un bouchon réseau sans accès externe pour Open-Meteo Marine
 * avec prise en charge de hauteurs absentes (`null`).
 */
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

function buildSineSeries(
  startUtcMs: number,
  endUtcMs: number,
  peakUtcMs: number,
  overrides: Map<number, number | null>
): Array<{ utcMs: number; mslHeight: number | null }> {
  const series: Array<{ utcMs: number; mslHeight: number | null }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    if (overrides.has(ms)) {
      series.push({ utcMs: ms, mslHeight: overrides.get(ms)! });
      continue;
    }
    const hoursFromPeak = (ms - peakUtcMs) / 3600_000;
    const h = Math.round(2.4 * Math.cos((hoursFromPeak * Math.PI) / 6) * 100) / 100;
    series.push({ utcMs: ms, mslHeight: h });
  }
  return series;
}

test('Open-Meteo avec une puis deux heures null hors extrema : aucune fausse marée à 5,9 m et vraies marées conservées', async () => {
  // Données synthétiques du 14 au 16 janvier 2027 (CET, UTC+1) :
  // PM à 00:00 et 12:00 CET (+2,4 m MSL = 8,3 m), BM à 06:00 et 18:00 CET (-2,4 m MSL = 3,5 m).
  // - 08:00 CET (07:00 UTC) : 1 heure null en montée (voisins à -1,2 m et 0,0 m ; sans correction, 0 m créait une fausse PM).
  // - 14:00 et 15:00 CET (13:00 et 14:00 UTC) : 2 heures null en descente, suivies d'un point à +0,3 m MSL (6,2 m) à 16:00 ;
  //   sans correction, le remplacement par 0 m (5,9 m) créait un palier de fausse BM à 14:30 et une fausse PM à 16:00.
  const startUtcMs = Date.UTC(2027, 0, 13, 23, 0, 0); // 14/01 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 16, 22, 0, 0);   // 16/01 23:00 CET
  const peakUtcMs = Date.UTC(2027, 0, 15, 11, 0, 0);  // 15/01 12:00 CET

  const overrides = new Map<number, number | null>([
    [Date.UTC(2027, 0, 15, 7, 0, 0), null],  // 08:00 CET (1 heure absente)
    [Date.UTC(2027, 0, 15, 8, 0, 0), -0.4],  // 09:00 CET (5,5 m, sous 5,9 m)
    [Date.UTC(2027, 0, 15, 13, 0, 0), null], // 14:00 CET (2 heures absentes)
    [Date.UTC(2027, 0, 15, 14, 0, 0), null], // 15:00 CET
    [Date.UTC(2027, 0, 15, 15, 0, 0), 0.3],  // 16:00 CET (6,2 m, au-dessus de 5,9 m)
  ]);

  setupMockOpenMeteoNullableSeries(
    buildSineSeries(startUtcMs, endUtcMs, peakUtcMs, overrides)
  );

  const jan15 = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15.source, 'openmeteo');
  assert.deepEqual(
    jan15.events.map((e) => `${e.type} ${formatParisHM(e.time)}`),
    ['PM 00:00', 'BM 06:00', 'PM 12:00', 'BM 18:00']
  );
});

test('Open-Meteo avec deux heures null (ou une heure null) au sommet d’une PM : ni fausse BM à 5,9 m ni fausse PM au bord du trou', async () => {
  // Reproduction CRO-370 dans le flux Open-Meteo : autour de midi le 15/01/2027,
  // hauteurs [7, 8, null, null, 8, 7] (soit [1.1, 2.1, null, null, 2.1, 1.1] MSL).
  const startUtcMs = Date.UTC(2027, 0, 13, 23, 0, 0);
  const endUtcMs = Date.UTC(2027, 0, 16, 22, 0, 0);
  const peakUtcMs = Date.UTC(2027, 0, 15, 11, 0, 0); // 12:00 CET

  const twoNullOverrides = new Map<number, number | null>([
    [Date.UTC(2027, 0, 15, 9, 0, 0), 1.1],  // 10:00 CET -> 7,0 m
    [Date.UTC(2027, 0, 15, 10, 0, 0), 2.1], // 11:00 CET -> 8,0 m (touche le trou)
    [Date.UTC(2027, 0, 15, 11, 0, 0), null], // 12:00 CET -> trou
    [Date.UTC(2027, 0, 15, 12, 0, 0), null], // 13:00 CET -> trou
    [Date.UTC(2027, 0, 15, 13, 0, 0), 2.1], // 14:00 CET -> 8,0 m (touche le trou)
    [Date.UTC(2027, 0, 15, 14, 0, 0), 1.1], // 15:00 CET -> 7,0 m
  ]);

  setupMockOpenMeteoNullableSeries(
    buildSineSeries(startUtcMs, endUtcMs, peakUtcMs, twoNullOverrides)
  );

  const jan15TwoNulls = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15TwoNulls.source, 'openmeteo');
  const aroundMiddayTwoNulls = jan15TwoNulls.events.filter(
    (e) =>
      e.time.getTime() >= Date.UTC(2027, 0, 15, 9, 0, 0) &&
      e.time.getTime() <= Date.UTC(2027, 0, 15, 14, 0, 0)
  );
  assert.deepEqual(
    aroundMiddayTwoNulls,
    [],
    'aucune fausse BM à 5,9 m ni fausse PM touchant le trou de 2 h ne doit être créée'
  );

  // Même cas avec une seule heure null : [7, 8, null, 8, 7].
  const oneNullOverrides = new Map<number, number | null>([
    [Date.UTC(2027, 0, 15, 9, 0, 0), 1.1],   // 10:00 CET -> 7,0 m
    [Date.UTC(2027, 0, 15, 10, 0, 0), 2.1],  // 11:00 CET -> 8,0 m (touche le trou)
    [Date.UTC(2027, 0, 15, 11, 0, 0), null], // 12:00 CET -> trou
    [Date.UTC(2027, 0, 15, 12, 0, 0), 2.1],  // 13:00 CET -> 8,0 m (touche le trou)
    [Date.UTC(2027, 0, 15, 13, 0, 0), 1.1],  // 14:00 CET -> 7,0 m
  ]);

  setupMockOpenMeteoNullableSeries(
    buildSineSeries(startUtcMs, endUtcMs, peakUtcMs, oneNullOverrides)
  );

  const jan15OneNull = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15OneNull.source, 'openmeteo');
  const aroundMiddayOneNull = jan15OneNull.events.filter(
    (e) =>
      e.time.getTime() >= Date.UTC(2027, 0, 15, 9, 0, 0) &&
      e.time.getTime() <= Date.UTC(2027, 0, 15, 13, 0, 0)
  );
  assert.deepEqual(
    aroundMiddayOneNull,
    [],
    'aucune fausse BM à 5,9 m ni fausse PM touchant le trou d’1 h ne doit être créée'
  );
});

test('Open-Meteo avec une vraie hauteur 0,0 m MSL : conservée comme 5,9 m (non confondue avec null)', async () => {
  const startUtcMs = Date.UTC(2027, 0, 13, 23, 0, 0);
  const endUtcMs = Date.UTC(2027, 0, 16, 22, 0, 0);
  const peakUtcMs = Date.UTC(2027, 0, 15, 11, 0, 0); // PM 12:00 CET

  // Vraie BM peu profonde exactement à 0,0 m MSL (5,9 m) le 15/01 à 06:00 CET (05:00 UTC).
  const overrides = new Map<number, number | null>([
    [Date.UTC(2027, 0, 15, 4, 0, 0), 0.5], // 05:00 CET -> 6,4 m
    [Date.UTC(2027, 0, 15, 5, 0, 0), 0.0], // 06:00 CET -> 5,9 m (vraie donnée)
    [Date.UTC(2027, 0, 15, 6, 0, 0), 0.5], // 07:00 CET -> 6,4 m
  ]);

  setupMockOpenMeteoNullableSeries(
    buildSineSeries(startUtcMs, endUtcMs, peakUtcMs, overrides)
  );

  const jan15 = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15.source, 'openmeteo');
  const morningBm = jan15.events.find(
    (e) => e.type === 'BM' && formatParisHM(e.time) === '06:00'
  );
  assert.ok(morningBm, 'une vraie BM à 0,0 m MSL (5,9 m) doit rester détectée');
  assert.ok(Math.abs(morningBm.height - 5.9) < 0.001);
});

test('Open-Meteo entièrement null : aucune marée fabriquée et bascule propre sur mock', async () => {
  const startUtcMs = Date.UTC(2027, 0, 13, 23, 0, 0);
  const endUtcMs = Date.UTC(2027, 0, 16, 22, 0, 0);
  const series: Array<{ utcMs: number; mslHeight: number | null }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    series.push({ utcMs: ms, mslHeight: null });
  }
  setupMockOpenMeteoNullableSeries(series);

  const jan15 = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15.source, 'mock');
});

test('detectPMBM : ignore les hauteurs absentes (null / NaN) et les extrema qui touchent un trou', () => {
  const baseUtcMs = Date.UTC(2027, 0, 15, 10, 0, 0);
  const makeHourly = (heights: (number | null)[]) =>
    heights.map((height, i) => ({
      time: new Date(baseUtcMs + i * 3600_000),
      height,
    }));

  // 1) Trou de 2 heures et trou d’1 heure entre deux pics [7, 8, ..., 8, 7] :
  //    aucune fausse BM au milieu ni fausse PM sur les heures qui touchent le trou.
  assert.deepEqual(detectPMBM(makeHourly([7, 8, null, null, 8, 7])), []);
  assert.deepEqual(detectPMBM(makeHourly([7, 8, null, 8, 7])), []);

  // 2) Palier qui touche un trou à droite ou à gauche : ignoré.
  assert.deepEqual(detectPMBM(makeHourly([7, 8, 8, null, 7])), []);
  assert.deepEqual(detectPMBM(makeHourly([7, null, 8, 8, 7])), []);

  // 3) Extrema isolé et palier qui ne touchent pas le trou : tous deux conservés.
  const mixed = detectPMBM(makeHourly([6, 8, 7, null, null, 5, 3.5, 3.5, 5]));
  assert.deepEqual(
    mixed.map((e) => ({
      type: e.type,
      hourOffset: (e.time.getTime() - baseUtcMs) / 3600_000,
      height: e.height,
    })),
    [
      { type: 'PM', hourOffset: 1, height: 8 },
      { type: 'BM', hourOffset: 6.5, height: 3.5 },
    ]
  );

  // 4) Trous en bord de série, série entièrement null et valeur non finie (NaN).
  const edged = detectPMBM(makeHourly([null, 7, 8, 7, null]));
  assert.deepEqual(
    edged.map((e) => ({
      type: e.type,
      hourOffset: (e.time.getTime() - baseUtcMs) / 3600_000,
      height: e.height,
    })),
    [{ type: 'PM', hourOffset: 2, height: 8 }]
  );
  assert.deepEqual(detectPMBM(makeHourly([null, null, null])), []);
  assert.deepEqual(detectPMBM(makeHourly([7, 8, Number.NaN, 8, 7])), []);
});
