import assert from 'node:assert/strict';
import test from 'node:test';
import { getTideDataForDate } from '../src/lib/tideEngine.ts';

const parisHourMinute = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatParisHM(date: Date): string {
  return parisHourMinute.format(date);
}

/**
 * Simule la réponse Open-Meteo Marine en `timeformat=unixtime` avec une marée
 * sinusoïdale synthétique (données fabriquées pour les essais, pas des relevés réels).
 *
 * Open-Meteo borne [start_date, end_date] avec un `utc_offset_seconds` fixe
 * (par ex. +3600 s quand la requête est émise en hiver), mais les timestamps
 * `hourly.time` en `unixtime` restent des secondes Unix UTC exactes.
 */
function setupSyntheticMarine(options: {
  peakUtcMs: number;
  requestUtcOffsetSeconds: number;
  amplitudeMeters?: number;
}) {
  const { peakUtcMs, requestUtcOffsetSeconds, amplitudeMeters = 2.6 } = options;
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });

  const marineRequests: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.startsWith('/api/shom')) {
      return new Response('', { status: 503 });
    }
    if (url.hostname === 'marine-api.open-meteo.com') {
      marineRequests.push(url);
      assert.equal(url.searchParams.get('timeformat'), 'unixtime');
      assert.equal(url.searchParams.get('timezone'), 'Europe/Paris');

      const startDate = url.searchParams.get('start_date')!;
      const endDate = url.searchParams.get('end_date')!;
      const startUtcMs = Date.parse(`${startDate}T00:00:00Z`) - requestUtcOffsetSeconds * 1000;
      const endUtcMs = Date.parse(`${endDate}T23:00:00Z`) - requestUtcOffsetSeconds * 1000;

      const time: number[] = [];
      const sea_level_height_msl: number[] = [];
      for (let ms = startUtcMs; ms <= endUtcMs; ms += 3600_000) {
        time.push(Math.floor(ms / 1000));
        const hoursFromPeak = (ms - peakUtcMs) / 3600_000;
        sea_level_height_msl.push(amplitudeMeters * Math.cos((hoursFromPeak * Math.PI) / 6));
      }

      return Response.json({
        utc_offset_seconds: requestUtcOffsetSeconds,
        timezone: 'Europe/Paris',
        hourly_units: { time: 'unixtime', sea_level_height_msl: 'm' },
        hourly: { time, sea_level_height_msl },
      });
    }
    // Météo pression (non appliquée sur Open-Meteo Marine)
    return new Response('', { status: 503 });
  };

  return { storage, marineRequests };
}

test('date d’été (4 septembre 2026) demandée en hiver (GMT+1 fixe) : la PM reste à 12:00 heure de Paris', async () => {
  // Données fabriquées : PM physique à 10:00 UTC = 12:00 CEST (UTC+2),
  // alors que la requête émise en hiver utilise utc_offset_seconds = +3600 (GMT+1).
  const peakUtcMs = Date.UTC(2026, 8, 4, 10, 0, 0);
  const { marineRequests } = setupSyntheticMarine({
    peakUtcMs,
    requestUtcOffsetSeconds: 3600,
  });

  const data = await getTideDataForDate(new Date(2026, 8, 4, 12));
  assert.equal(data.source, 'openmeteo');
  assert.equal(marineRequests.length, 1);

  const middayPm = data.events.find((e) => e.type === 'PM' && formatParisHM(e.time) === '12:00');
  assert.ok(middayPm, 'une PM à 12:00 heure de Paris (et non 11:00) doit être présente');
  assert.equal(middayPm.time.getTime(), peakUtcMs);

  const middayWindow = data.windows.find(
    (w) => w.openTime.getTime() < peakUtcMs && w.closeTime.getTime() > peakUtcMs
  );
  assert.ok(middayWindow, 'une fenêtre d’ouverture doit encadrer la PM de 12:00 CEST');
});

test('date d’hiver (29 décembre 2026) : la PM conserve son instant exact en CET (UTC+1)', async () => {
  // Données fabriquées : PM physique à 11:00 UTC = 12:00 CET (UTC+1).
  const peakUtcMs = Date.UTC(2026, 11, 29, 11, 0, 0);
  setupSyntheticMarine({
    peakUtcMs,
    requestUtcOffsetSeconds: 3600,
  });

  const data = await getTideDataForDate(new Date(2026, 11, 29, 12));
  assert.equal(data.source, 'openmeteo');

  const middayPm = data.events.find((e) => e.type === 'PM' && formatParisHM(e.time) === '12:00');
  assert.ok(middayPm, 'une PM à 12:00 heure de Paris doit être présente');
  assert.equal(middayPm.time.getTime(), peakUtcMs);
});

test('passage à l’heure d’été du 28 mars 2027 : saut 01:59 -> 03:00 sans décalage ni heure fictive', async () => {
  // Données fabriquées : PM physique à 01:00 UTC = 03:00 CEST juste après le saut d’heure,
  // puis seconde PM 12 h physiques plus tard à 13:00 UTC = 15:00 CEST.
  // La requête est simulée avant le passage (utc_offset_seconds = +3600).
  const morningPeakUtcMs = Date.UTC(2027, 2, 28, 1, 0, 0);
  const afternoonPeakUtcMs = Date.UTC(2027, 2, 28, 13, 0, 0);
  setupSyntheticMarine({
    peakUtcMs: morningPeakUtcMs,
    requestUtcOffsetSeconds: 3600,
  });

  const data = await getTideDataForDate(new Date(2027, 2, 28, 12));
  assert.equal(data.source, 'openmeteo');

  const pms = data.events.filter((e) => e.type === 'PM');
  assert.equal(pms.length, 2);
  assert.equal(pms[0].time.getTime(), morningPeakUtcMs);
  assert.equal(formatParisHM(pms[0].time), '03:00');
  assert.equal(pms[1].time.getTime(), afternoonPeakUtcMs);
  assert.equal(formatParisHM(pms[1].time), '15:00');

  // La fenêtre matinale ouvre avant le passage (en CET, avant 01:00 UTC)
  // et ferme après (en CEST, après 01:00 UTC) avec la vraie durée physique.
  const morningWindow = data.windows.find(
    (w) => w.openTime.getTime() < morningPeakUtcMs && w.closeTime.getTime() > morningPeakUtcMs
  );
  assert.ok(morningWindow, 'la fenêtre matinale doit traverser le changement d’heure');
  assert.ok(morningWindow.openTime.getTime() < Date.UTC(2027, 2, 28, 1, 0, 0));
  assert.ok(morningWindow.closeTime.getTime() > Date.UTC(2027, 2, 28, 1, 0, 0));
  assert.equal(
    morningWindow.durationMinutes,
    (morningWindow.closeTime.getTime() - morningWindow.openTime.getTime()) / 60_000
  );
  assert.ok(
    morningWindow.durationMinutes > 120 && morningWindow.durationMinutes < 240,
    `durée physique attendue entre 2 h et 4 h, reçue : ${morningWindow.durationMinutes} min`
  );

  // Aucun point de la courbe du 28 mars ne peut afficher l’heure inexistante 02:xx à Paris.
  const phantomHourPoints = data.curve.filter((p) => formatParisHM(p.time).startsWith('02:'));
  assert.equal(phantomHourPoints.length, 0);
});

test('passage à l’heure d’hiver du 25 octobre 2026 demandé en hiver : les deux passages de 02:00 restent distincts', async () => {
  // Données fabriquées : PM physique à 00:00 UTC (= 02:00 CEST, UTC+2)
  // puis seconde PM 12 h physiques plus tard à 12:00 UTC (= 13:00 CET, UTC+1).
  const firstPeakUtcMs = Date.UTC(2026, 9, 25, 0, 0, 0);
  const secondPeakUtcMs = Date.UTC(2026, 9, 25, 12, 0, 0);
  setupSyntheticMarine({
    peakUtcMs: firstPeakUtcMs,
    requestUtcOffsetSeconds: 3600,
  });

  const data = await getTideDataForDate(new Date(2026, 9, 25, 12));
  assert.equal(data.source, 'openmeteo');

  const pms = data.events.filter((e) => e.type === 'PM');
  assert.equal(pms.length, 2);
  assert.equal(pms[0].time.getTime(), firstPeakUtcMs);
  assert.equal(formatParisHM(pms[0].time), '02:00');
  assert.equal(pms[1].time.getTime(), secondPeakUtcMs);
  assert.equal(formatParisHM(pms[1].time), '13:00');
});

test('cache à l’ancien format (om-range-v3 en chaînes ISO) ignoré au profit d’une requête unixtime', async () => {
  const peakUtcMs = Date.UTC(2026, 8, 4, 10, 0, 0);
  const { storage, marineRequests } = setupSyntheticMarine({
    peakUtcMs,
    requestUtcOffsetSeconds: 3600,
  });

  // Données fabriquées à l’ancien format : chaînes ISO naïves décalées d’1 h (PM à 11:00).
  const legacyTimes: string[] = [];
  const legacyHeights: number[] = [];
  for (let h = 0; h < 72; h++) {
    const day = 3 + Math.floor(h / 24);
    const hour = h % 24;
    legacyTimes.push(`2026-09-0${day}T${String(hour).padStart(2, '0')}:00`);
    legacyHeights.push(2.6 * Math.cos(((h - 35) * Math.PI) / 6)); // pic à 2026-09-04T11:00
  }
  storage.set(
    'om-range-v3-2026-09-03-2026-09-05',
    JSON.stringify({ timestamp: Date.now(), data: { times: legacyTimes, heights: legacyHeights } })
  );

  const first = await getTideDataForDate(new Date(2026, 8, 4, 12));
  assert.equal(first.source, 'openmeteo');
  assert.equal(marineRequests.length, 1);
  assert.equal(storage.get('om-range-v3-2026-09-03-2026-09-05'), undefined);
  assert.ok(storage.get('om-range-v4-2026-09-03-2026-09-05'));

  const pm = first.events.find((e) => e.type === 'PM' && formatParisHM(e.time) === '12:00');
  assert.ok(pm, 'l’ancien cache v3 décalé à 11:00 ne doit pas être utilisé');
  assert.equal(pm.time.getTime(), peakUtcMs);

  // Second appel : le nouveau cache v4 est réutilisé sans nouvel appel réseau.
  const second = await getTideDataForDate(new Date(2026, 8, 4, 12));
  assert.equal(marineRequests.length, 1);
  assert.deepEqual(second.events, first.events);
});

test('entrée de cache v4 corrompue à l’ancien format (chaînes ISO) rejetée et rechargée proprement', async () => {
  const peakUtcMs = Date.UTC(2026, 8, 4, 10, 0, 0);
  const { storage, marineRequests } = setupSyntheticMarine({
    peakUtcMs,
    requestUtcOffsetSeconds: 3600,
  });

  storage.set(
    'om-range-v4-2026-09-03-2026-09-05',
    JSON.stringify({
      timestamp: Date.now(),
      data: { times: ['2026-09-04T11:00'], heights: [2.6] },
    })
  );

  const data = await getTideDataForDate(new Date(2026, 8, 4, 12));
  assert.equal(data.source, 'openmeteo');
  assert.equal(marineRequests.length, 1);
  const pm = data.events.find((e) => e.type === 'PM' && formatParisHM(e.time) === '12:00');
  assert.ok(pm);
  assert.equal(pm.time.getTime(), peakUtcMs);
});
