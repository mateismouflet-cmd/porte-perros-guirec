import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  detectPMBM,
  getTideDataForDate,
  type HourlyTideData,
} from '../src/lib/tideEngine.ts';

const previousTz = process.env.TZ;
const originalFetch = globalThis.fetch;
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'localStorage'
);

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

const parisHourMinute = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatParis(date: Date): string {
  return parisDateTime.format(date);
}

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
 * Configure un bouchon réseau sans accès externe :
 * - SHOM répond 503 (repli immédiat sur Open-Meteo Marine) ;
 * - Open-Meteo Marine renvoie la série fournie en `timeformat=unixtime` ;
 * - Open-Meteo Weather répond 503 (la pression est déjà incluse dans le repli marin).
 */
function setupMockOpenMeteoSeries(
  series: Array<{ utcMs: number; mslHeight: number }>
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

  const heightBySec = new Map<number, number>(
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
      // Janvier : CET (UTC+1) ; on sélectionne les points couvrant [start_date 00:00, end_date 23:00] CET.
      const startUtcMs = Date.parse(`${startDate}T00:00:00Z`) - 3600_000;
      const endUtcMs = Date.parse(`${endDate}T23:00:00Z`) - 3600_000;

      const time: number[] = [];
      const sea_level_height_msl: number[] = [];
      for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
        const sec = Math.floor(ms / 1000);
        const h = heightBySec.get(sec);
        assert.notEqual(
          h,
          undefined,
          `hauteur manquante dans le jeu de test pour ${new Date(ms).toISOString()}`
        );
        time.push(sec);
        sea_level_height_msl.push(h!);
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

/**
 * Construit le jeu du 4 janvier 2027 (du 03/01 00:00 au 06/01 23:00 CET) :
 * - Du 04/01 17:00 au 05/01 05:00 CET : valeurs brutes exactes Open-Meteo
 *   relevées sur CRO-362 (avec le palier de basse mer -2,34 m à 22:00 et 23:00).
 * - Avant le 04/01 17:00 et après le 05/01 05:00 : valeurs synthétiques inventées
 *   pour encadrer les marées voisines (BM le 04/01 vers 10:00, PM vers 16:16 ~ 7,90 m,
 *   descente après la PM du 05/01 vers 04:45).
 */
function buildJan4Series(): Array<{ utcMs: number; mslHeight: number }> {
  // Valeurs brutes réelles Open-Meteo du 04/01/2027 17:00 CET au 05/01/2027 05:00 CET
  const realStartUtcMs = Date.UTC(2027, 0, 4, 16, 0, 0); // 17:00 CET
  const realRawMsl = [
    1.8,   // 04/01 17:00 CET
    1.23,  // 04/01 18:00 CET
    0.34,  // 04/01 19:00 CET
    -0.73, // 04/01 20:00 CET
    -1.73, // 04/01 21:00 CET
    -2.34, // 04/01 22:00 CET (palier BM)
    -2.34, // 04/01 23:00 CET (palier BM)
    -1.75, // 05/01 00:00 CET
    -0.75, // 05/01 01:00 CET
    0.41,  // 05/01 02:00 CET
    1.44,  // 05/01 03:00 CET
    2.08,  // 05/01 04:00 CET
    2.2,   // 05/01 05:00 CET
  ];
  const realByUtcMs = new Map<number, number>();
  realRawMsl.forEach((h, i) => {
    realByUtcMs.set(realStartUtcMs + i * 3600_000, h);
  });

  // Complément synthétique inventé avant (03/01 00:00 -> 04/01 16:00 CET)
  // et après (05/01 06:00 -> 06/01 23:00 CET) : onde sinusoïdale de période 12,4 h
  // calée autour de la PM du 04/01 à 16:16 CET (~7,90 m) et de la PM du 05/01 à 04:45 CET.
  const series: Array<{ utcMs: number; mslHeight: number }> = [];
  const rangeStartUtcMs = Date.UTC(2027, 0, 2, 23, 0, 0); // 03/01 00:00 CET
  const rangeEndUtcMs = Date.UTC(2027, 0, 6, 22, 0, 0);   // 06/01 23:00 CET
  const pmAfternoonUtcMs = Date.UTC(2027, 0, 4, 15, 16, 0); // 16:16 CET

  for (let ms = rangeStartUtcMs; ms <= rangeEndUtcMs; ms += 3600_000) {
    const real = realByUtcMs.get(ms);
    if (real !== undefined) {
      series.push({ utcMs: ms, mslHeight: real });
    } else {
      const hoursFromPm = (ms - pmAfternoonUtcMs) / 3600_000;
      const synthetic =
        Math.round((-0.15 + 2.15 * Math.cos((2 * Math.PI * hoursFromPm) / 12.4)) * 100) / 100;
      series.push({ utcMs: ms, mslHeight: synthetic });
    }
  }

  return series;
}

test('4 janvier 2027 (CRO-362) : basse mer à deux heures égales (-2,34 m à 22:00 et 23:00) reconnue vers 22:30, fermeture vers 17:10-17:25 et nuit du 5 séparée', async () => {
  const series = buildJan4Series();
  setupMockOpenMeteoSeries(series);

  const jan4 = await getTideDataForDate(new Date(2027, 0, 4, 12));
  assert.equal(jan4.source, 'openmeteo');

  // La basse mer du soir doit être détectée une seule fois, exactement à 22:30 CET.
  const eveningBms = jan4.events.filter(
    (e) => e.type === 'BM' && e.time.getTime() >= Date.UTC(2027, 0, 4, 19, 0, 0)
  );
  assert.equal(eveningBms.length, 1, 'une seule BM doit être reconnue sur le palier 22:00-23:00');
  assert.equal(formatParis(eveningBms[0].time), '04/01/2027 22:30');
  assert.ok(Math.abs(eveningBms[0].height - 3.56) < 0.001);

  // La plage de l’après-midi du 4 janvier s’ouvre avant la PM (~14:50) et se ferme
  // peu après 17:00 (et surtout pas à 06:03 le lendemain !).
  const afternoonWindow = jan4.windows.find(
    (w) => w.openTime.getTime() >= Date.UTC(2027, 0, 4, 12, 0, 0)
  );
  assert.ok(afternoonWindow, 'une plage d’ouverture est attendue l’après-midi du 4 janvier');
  assert.ok(
    afternoonWindow.durationMinutes >= 120 && afternoonWindow.durationMinutes <= 210,
    `durée raisonnable attendue (~2h30), reçue : ${afternoonWindow.durationMinutes.toFixed(1)} min (${formatParis(afternoonWindow.openTime)} -> ${formatParis(afternoonWindow.closeTime)})`
  );
  assert.equal(
    afternoonWindow.closeTime.getDate(),
    4,
    `la fermeture doit avoir lieu le 4 janvier, pas le lendemain (reçue : ${formatParis(afternoonWindow.closeTime)})`
  );
  assert.ok(
    afternoonWindow.closeTime.getTime() >= Date.UTC(2027, 0, 4, 16, 0, 0) &&
      afternoonWindow.closeTime.getTime() <= Date.UTC(2027, 0, 4, 16, 45, 0),
    `fermeture attendue entre 17:00 et 17:45 CET, reçue : ${formatParis(afternoonWindow.closeTime)}`
  );

  // L’ouverture de la nuit du 4 au 5 janvier réapparaît séparément le 5 au matin.
  const jan5 = await getTideDataForDate(new Date(2027, 0, 5, 12));
  assert.equal(jan5.source, 'openmeteo');
  const nightWindow = jan5.windows.find(
    (w) => w.openTime.getTime() < Date.UTC(2027, 0, 5, 6, 0, 0)
  );
  assert.ok(nightWindow, 'l’ouverture de la nuit du 4 au 5 janvier doit apparaître à part');
  assert.ok(
    nightWindow.openTime.getTime() > afternoonWindow.closeTime.getTime() + 6 * 3600_000,
    `les deux plages doivent être bien séparées (${formatParis(afternoonWindow.closeTime)} puis ${formatParis(nightWindow.openTime)})`
  );
  assert.ok(
    nightWindow.openTime.getTime() >= Date.UTC(2027, 0, 5, 1, 30, 0) &&
      nightWindow.openTime.getTime() <= Date.UTC(2027, 0, 5, 2, 30, 0),
    `ouverture nocturne attendue vers 02:30-03:30 CET, reçue : ${formatParis(nightWindow.openTime)}`
  );
});

test('pleine mer à deux heures égales (et à trois heures égales) : reconnue une seule fois au milieu du palier', async () => {
  // Données synthétiques inventées du 10 au 12 janvier 2027 (CET, UTC+1) :
  // - le 11/01 : PM en palier de 2 heures à 12:00 et 13:00 CET (2,10 m MSL = 8,00 m) -> attendue à 12:30 ;
  // - le 11/01 : seconde PM en palier de 3 heures à 23:00, 00:00, 01:00 -> attendue le 12/01 à 00:00.
  const startUtcMs = Date.UTC(2027, 0, 9, 23, 0, 0); // 10/01 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 13, 22, 0, 0);  // 13/01 23:00 CET
  const basePeakUtcMs = Date.UTC(2027, 0, 11, 11, 30, 0); // 12:30 CET

  const series: Array<{ utcMs: number; mslHeight: number }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    const hoursFromPeak = (ms - basePeakUtcMs) / 3600_000;
    let h = Math.round(2.2 * Math.cos((hoursFromPeak * Math.PI) / 6) * 100) / 100;
    // Palier PM de 2 h le 11/01 à 12:00 et 13:00 CET (11:00 et 12:00 UTC)
    if (ms === Date.UTC(2027, 0, 11, 11, 0, 0) || ms === Date.UTC(2027, 0, 11, 12, 0, 0)) {
      h = 2.1;
    }
    // Palier PM de 3 h autour de minuit le 12/01 (23:00, 00:00, 01:00 CET = 22:00, 23:00, 00:00 UTC)
    if (
      ms === Date.UTC(2027, 0, 11, 22, 0, 0) ||
      ms === Date.UTC(2027, 0, 11, 23, 0, 0) ||
      ms === Date.UTC(2027, 0, 12, 0, 0, 0)
    ) {
      h = 2.05;
    }
    series.push({ utcMs: ms, mslHeight: h });
  }
  setupMockOpenMeteoSeries(series);

  const jan11 = await getTideDataForDate(new Date(2027, 0, 11, 12));
  assert.equal(jan11.source, 'openmeteo');

  const middayPms = jan11.events.filter(
    (e) => e.type === 'PM' && e.time.getTime() >= Date.UTC(2027, 0, 11, 9, 0, 0) &&
      e.time.getTime() <= Date.UTC(2027, 0, 11, 15, 0, 0)
  );
  assert.equal(middayPms.length, 1, 'une seule PM doit être détectée sur le palier 12:00-13:00');
  assert.equal(formatParisHM(middayPms[0].time), '12:30');
  assert.ok(Math.abs(middayPms[0].height - 8.0) < 0.001);

  const middayWindow = jan11.windows.find(
    (w) => w.openTime.getTime() < middayPms[0].time.getTime() &&
      w.closeTime.getTime() >= middayPms[0].time.getTime()
  );
  assert.ok(middayWindow, 'une plage d’ouverture doit encadrer la PM de 12:30');

  const jan12 = await getTideDataForDate(new Date(2027, 0, 12, 12));
  const midnightPms = jan12.events.filter(
    (e) => e.type === 'PM' && e.time.getTime() < Date.UTC(2027, 0, 12, 4, 0, 0)
  );
  assert.equal(midnightPms.length, 1, 'une seule PM doit être détectée sur le palier de 3 heures');
  assert.equal(formatParis(midnightPms[0].time), '12/01/2027 00:00');
  assert.ok(Math.abs(midnightPms[0].height - 7.95) < 0.001);
});

test('palier en pleine montée et en pleine descente : aucune fausse marée créée', async () => {
  // Données synthétiques inventées du 14 au 16 janvier 2027 (CET, UTC+1) :
  // onde sinusoïdale de période 12 h avec :
  // - un palier de 2 h en pleine montée le 15/01 à 09:00 et 10:00 CET (0,00 m MSL) ;
  // - un palier de 2 h en pleine descente le 15/01 à 15:00 et 16:00 CET (0,00 m MSL).
  const startUtcMs = Date.UTC(2027, 0, 13, 23, 0, 0); // 14/01 00:00 CET
  const endUtcMs = Date.UTC(2027, 0, 16, 22, 0, 0);   // 16/01 23:00 CET
  const peakUtcMs = Date.UTC(2027, 0, 15, 11, 0, 0);  // PM à 12:00 CET

  const series: Array<{ utcMs: number; mslHeight: number }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    const hoursFromPeak = (ms - peakUtcMs) / 3600_000;
    let h = Math.round(2.4 * Math.cos((hoursFromPeak * Math.PI) / 6) * 100) / 100;
    // Montée entre BM 06:00 (-2.4) et PM 12:00 (+2.4) : palier plat à 09:00 et 10:00 CET
    if (ms === Date.UTC(2027, 0, 15, 8, 0, 0) || ms === Date.UTC(2027, 0, 15, 9, 0, 0)) {
      h = 0.0;
    }
    // Descente entre PM 12:00 (+2.4) et BM 18:00 (-2.4) : palier plat à 15:00 et 16:00 CET
    if (ms === Date.UTC(2027, 0, 15, 14, 0, 0) || ms === Date.UTC(2027, 0, 15, 15, 0, 0)) {
      h = 0.0;
    }
    series.push({ utcMs: ms, mslHeight: h });
  }
  setupMockOpenMeteoSeries(series);

  const jan15 = await getTideDataForDate(new Date(2027, 0, 15, 12));
  assert.equal(jan15.source, 'openmeteo');

  // Exactement 4 marées attendues le 15/01 : PM 00:00, BM 06:00, PM 12:00, BM 18:00.
  assert.deepEqual(
    jan15.events.map((e) => `${e.type} ${formatParisHM(e.time)}`),
    ['PM 00:00', 'BM 06:00', 'PM 12:00', 'BM 18:00']
  );
});

test('journée ordinaire sans palier : extrema paraboliques et fenêtres strictement inchangés', async () => {
  // Données synthétiques inventées (du 19 au 21 janvier 2027, CET) sans aucune valeur consécutive égale.
  // Pic décalé de +18 min par rapport à l’heure ronde (14:18 CET) pour exercer l’affinement parabolique.
  const startUtcMs = Date.UTC(2027, 0, 18, 23, 0, 0);
  const endUtcMs = Date.UTC(2027, 0, 21, 22, 0, 0);
  const peakUtcMs = Date.UTC(2027, 0, 20, 13, 18, 0); // 14:18 CET

  const series: Array<{ utcMs: number; mslHeight: number }> = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
    const hoursFromPeak = (ms - peakUtcMs) / 3600_000;
    const h = Math.round(2.3 * Math.cos((hoursFromPeak * Math.PI) / 6) * 1000) / 1000;
    series.push({ utcMs: ms, mslHeight: h });
  }
  setupMockOpenMeteoSeries(series);

  // Calcul parabolique de référence sur les 3 points 13:00, 14:00, 15:00 CET (12:00, 13:00, 14:00 UTC)
  const hAt = (utcMs: number) => series.find((p) => p.utcMs === utcMs)!.mslHeight + 5.9;
  const a = hAt(Date.UTC(2027, 0, 20, 12, 0, 0));
  const b = hAt(Date.UTC(2027, 0, 20, 13, 0, 0));
  const c = hAt(Date.UTC(2027, 0, 20, 14, 0, 0));
  const expectedOffset = (0.5 * (a - c)) / (a - 2 * b + c);
  const expectedPmTimeMs = Date.UTC(2027, 0, 20, 13, 0, 0) + expectedOffset * 3600_000;
  const expectedPmHeight = b - 0.25 * (a - c) * expectedOffset;

  const jan20 = await getTideDataForDate(new Date(2027, 0, 20, 12));
  assert.equal(jan20.source, 'openmeteo');
  assert.deepEqual(
    jan20.events.map((e) => e.type),
    ['PM', 'BM', 'PM', 'BM']
  );

  const afternoonPm = jan20.events[2];
  assert.equal(afternoonPm.time.getTime(), new Date(expectedPmTimeMs).getTime());
  assert.equal(afternoonPm.height, expectedPmHeight);
  assert.equal(jan20.windows.length, 2);
});

test('detectPMBM : gère les paliers PM/BM (2 ou 3 heures), ignore les paliers en montée/descente et préserve les extrema ordinaires', () => {
  const baseUtcMs = Date.UTC(2027, 0, 4, 10, 0, 0);
  const makeHourly = (heights: number[]): HourlyTideData[] =>
    heights.map((height, i) => ({
      time: new Date(baseUtcMs + i * 3600_000),
      height,
    }));

  // 1) Palier BM de 2 h (indices 2 et 3), palier en montée (indices 5 et 6),
  //    palier PM de 2 h (indices 8 et 9), palier en descente (indices 11 et 12),
  //    BM isolée (indice 14), palier PM de 3 h (indices 16, 17, 18).
  const heights = [
    6.0, // 0
    4.5, // 1
    3.5, // 2 \ BM palier 2h -> milieu 2.5
    3.5, // 3 /
    4.8, // 4
    6.0, // 5 \ montée plate -> ignoré
    6.0, // 6 /
    7.2, // 7
    8.1, // 8 \ PM palier 2h -> milieu 8.5
    8.1, // 9 /
    7.0, // 10
    5.8, // 11 \ descente plate -> ignoré
    5.8, // 12 /
    4.4, // 13
    3.2, // 14 -> BM isolée -> indice 14
    5.5, // 15
    8.3, // 16 \
    8.3, // 17  | PM palier 3h -> milieu 17
    8.3, // 18 /
    6.1, // 19
  ];

  const events = detectPMBM(makeHourly(heights));
  assert.deepEqual(
    events.map((e) => ({
      type: e.type,
      hourOffset: (e.time.getTime() - baseUtcMs) / 3600_000,
      height: e.height,
    })),
    [
      { type: 'BM', hourOffset: 2.5, height: 3.5 },
      { type: 'PM', hourOffset: 8.5, height: 8.1 },
      { type: 'BM', hourOffset: 14, height: 3.2 },
      { type: 'PM', hourOffset: 17, height: 8.3 },
    ]
  );

  // 2) Paliers aux bords ou série entièrement plate : aucun faux extremum.
  assert.deepEqual(detectPMBM(makeHourly([5, 5, 5, 5])), []);
  assert.deepEqual(detectPMBM(makeHourly([8, 8, 6, 4, 4])), []);
});
