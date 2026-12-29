/**
 * Moteur de calcul des marées pour Perros-Guirec
 *
 * Source primaire : prédictions officielles SHOM (port principal
 * PERROS-GUIREC_TRESTRAOU) — heures/hauteurs PM-BM, coefficients officiels
 * et courbe de hauteur d'eau au pas de 5 minutes, référencée au zéro
 * hydrographique (la même référence que les seuils de l'automate de la porte).
 * L'API SHOM exige un Referer "maree.shom.fr" : les appels passent par le
 * proxy Vite `/api/shom` (voir vite.config.ts).
 *
 * Repli : Open-Meteo Marine (`sea_level_height_msl`). Ces hauteurs sont
 * référencées au niveau moyen. On conserve les heures du modèle et on
 * ajoute 5,9 m aux hauteurs pour estimer le niveau au zéro hydrographique.
 * L’interface signale cette estimation via `TideData.source`.
 *
 * Dernier recours : une journée type embarquée (source 'mock').
 */

// ============================================================
// Types
// ============================================================

export interface TideEvent {
  time: Date;
  type: 'PM' | 'BM';
  height: number; // mètres au-dessus du zéro hydrographique
  /** Coefficient officiel SHOM (uniquement sur les PM, si source = shom) */
  coefficient?: number;
}

export interface TideWindow {
  openTime: Date;
  closeTime: Date;
  durationMinutes: number;
}

export type TideReversalType = 'fin_jusant' | 'fin_flot';

export interface TideReversal {
  time: Date;
  type: TideReversalType;
  /** Pleine mer utilisée comme référence pour le calcul de la renverse. */
  referencePmTime: Date;
}

export interface HourlyTideData {
  time: Date;
  height: number;
}

export interface HourlyPressure {
  time: Date;
  pressure: number;
}

export interface PressureForecast {
  points: HourlyPressure[];
  /** Date de récupération, pas l'heure de production du modèle météo. */
  fetchedAt: Date | null;
}

/** auto = prévision horaire ; 0 = désactivée ; nombre non nul = simulation en mètres. */
export type PressureMode = 'auto' | number;
export type PressureStatus = 'applied' | 'partial' | 'unavailable' | 'disabled' | 'simulation' | 'included';

export type TideSource = 'shom' | 'openmeteo' | 'mock';

export interface TideData {
  events: TideEvent[];
  /** Renverses calculées qui tombent pendant le jour local demandé. */
  reversals: TideReversal[];
  windows: TideWindow[];
  coefficient: number | null;
  dayIncomplete: boolean;
  stateUncertain: boolean;
  nextWindowUncertain: boolean;
  currentHeight: number | null;
  isOpen: boolean;
  nextEvent: { type: 'open' | 'close'; time: Date } | null;
  /** Prochaine plage complète à venir dans l'horizon de données chargé */
  nextWindow: TideWindow | null;
  pressure: number | null;
  pressureCorrection: number;
  pressureStatus: PressureStatus;
  pressureUpdatedAt: Date | null;
  /** Provenance réelle des données affichées */
  source: TideSource;
  /** Courbe de hauteur d'eau du jour (pas 5 min si SHOM) pour les graphiques */
  curve: HourlyTideData[];
}

// ============================================================
// Constantes (règles de l'automate + calibration)
// ============================================================

/** Seuil d'ouverture de la porte (marée montante) */
export const GATE_OPEN_HEIGHT = 7.3;
/** Seuil de fermeture à marée descendante, coefficient < 70 */
export const GATE_CLOSE_LOW = 7.6;
/** Seuil de fermeture à marée descendante, coefficient >= 70 */
export const GATE_CLOSE_HIGH = 8.0;
/** Coefficient charnière vive-eau / morte-eau */
export const COEF_THRESHOLD = 70;

const SHOM_PROXY = '/api/shom';
const SHOM_HARBOR = 'PERROS-GUIREC_TRESTRAOU';

// Depuis le 29/12/2026, le décalage de juin (+38 min) fausse les horaires.
// La cause de ce changement reste inconnue (CRO-341).
const OM_TIME_SHIFT_MIN = 0;
// Passage du niveau moyen au zéro hydrographique à Perros.
const OM_HEIGHT_OFFSET = 5.9;

// Unité de hauteur approximative de Perros-Guirec (semi-marnage à coef 100),
// calibrée sur les coefficients officiels SHOM. Utilisée seulement quand le
// coefficient officiel n'est pas disponible.
const PERROS_HEIGHT_UNIT = 4.3;

// ============================================================
// Données de secours réalistes (Perros-Guirec)
// ============================================================

const MOCK_HEIGHTS = [
  5.82, 4.65, 3.58, 2.72, 2.15, 1.98, 2.21, 2.92, 4.01, 5.35, 6.72, 7.85,
  8.52, 8.55, 8.08, 7.18, 6.02, 4.78, 3.62, 2.68, 2.05, 1.85, 2.18, 3.02,
];

function generateMockDataForDate(date: Date): HourlyTideData[] {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  return MOCK_HEIGHTS.map((height, i) => ({
    time: new Date(day.getTime() + i * 3600 * 1000),
    height,
  }));
}

// ============================================================
// Utilitaires de date
// ============================================================

function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Repères de courant fournis pour le bassin :
 * - fin du jusant : 5 heures avant la pleine mer ;
 * - fin du flot : 1 heure 30 après la pleine mer.
 *
 * Les événements reçus couvrent la veille, le jour et le lendemain afin
 * qu'une renverse proche de minuit reste rattachée au bon jour civil.
 */
export function calculateTideReversals(
  events: TideEvent[],
  targetDate: Date
): TideReversal[] {
  const reversals: TideReversal[] = [];

  for (const event of events) {
    if (event.type !== 'PM') continue;

    const pmTimeMs = event.time.getTime();
    const endEbb = new Date(pmTimeMs - 5 * 3600 * 1000);
    const endFlood = new Date(pmTimeMs + 90 * 60 * 1000);

    reversals.push(
      {
        time: endEbb,
        type: 'fin_jusant',
        referencePmTime: new Date(pmTimeMs),
      },
      {
        time: endFlood,
        type: 'fin_flot',
        referencePmTime: new Date(pmTimeMs),
      }
    );
  }

  return reversals
    .filter((reversal) => isSameLocalDay(reversal.time, targetDate))
    .sort((a, b) => a.time.getTime() - b.time.getTime());
}

// ============================================================
// Cache localStorage
// ============================================================

interface CacheEntry {
  timestamp: number;
  data: unknown;
}

function getCached<T>(key: string, ttlMinutes: number): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const entry: CacheEntry = JSON.parse(raw);
    if (Date.now() - entry.timestamp > ttlMinutes * 60 * 1000) {
      localStorage.removeItem(key);
      return null;
    }
    return entry.data as T;
  } catch {
    return null;
  }
}

function setCache(key: string, data: unknown): void {
  try {
    const entry: CacheEntry = { timestamp: Date.now(), data };
    localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // Ignorer les erreurs de localStorage (quota, navigation privée…)
  }
}

// ============================================================
// Source primaire : SHOM
// ============================================================

// Les heures SHOM demandées en "utc=standard" sont en HEURE LÉGALE française
// (vérifié le 10/06/2026 contre maree.info et le programme de la capitainerie :
// PM 14:44 — ce n'est PAS de l'UTC+1, ne pas ajouter d'offset). On parse donc
// en heure locale du navigateur, l'app étant destinée à un usage en France.
const SHOM_CACHE_TTL_MIN = 7 * 24 * 60; // les prédictions sont déterministes
const SHOM_MAX_DURATION_DAYS = 7; // l'API renvoie 400 au-delà de 7 jours

interface ShomDayRaw {
  /** lignes hlt : [type, "HH:MM", "H.HH", coef] */
  hlt: [string, string, string, string][];
  /** points wl : ["HH:MM:SS", hauteur] */
  wl: [string, number][];
}

function shomDayCacheKey(dayKey: string): string {
  return `shom-day-v2-${dayKey}`;
}

async function fetchShomSpan(startKey: string, duration: number): Promise<void> {
  const base = `harborName=${SHOM_HARBOR}&duration=${duration}&date=${startKey}&utc=standard`;
  const [hltRes, wlRes] = await Promise.all([
    fetch(`${SHOM_PROXY}/spm/hlt?${base}&correlation=1`),
    fetch(`${SHOM_PROXY}/spm/wl?${base}&nbWaterLevels=288`),
  ]);
  if (!hltRes.ok || !wlRes.ok) throw new Error('API SHOM indisponible');
  const hlt: Record<string, [string, string, string, string][]> = await hltRes.json();
  const wl: Record<string, [string, number][]> = await wlRes.json();

  for (const dayKey of Object.keys(wl)) {
    const raw: ShomDayRaw = { hlt: hlt[dayKey] ?? [], wl: wl[dayKey] ?? [] };
    if (raw.wl.length > 0) setCache(shomDayCacheKey(dayKey), raw);
  }
}

/**
 * Garantit la présence en cache des jours SHOM [start, start + count - 1].
 * Une seule requête pour tout l'intervalle manquant.
 */
let shomUnavailableUntil = 0;

export async function ensureShomDays(start: Date, count: number): Promise<boolean> {
  const missing: string[] = [];
  for (let i = 0; i < count; i++) {
    const key = formatDateKey(addDays(start, i));
    if (!getCached<ShomDayRaw>(shomDayCacheKey(key), SHOM_CACHE_TTL_MIN)) {
      missing.push(key);
    }
  }
  if (missing.length === 0) return true;
  if (Date.now() < shomUnavailableUntil) return false;

  try {
    const first = missing[0];
    const last = missing[missing.length - 1];
    // L'endpoint SHOM spm/hlt refuse une demande d'UN seul jour (duration=1) ;
    // dès 2 jours il répond normalement. Lorsqu'il ne reste qu'un jour à
    // charger, on redemande donc aussi le jour PRÉCÉDENT. Celui-ci est déjà
    // publié (et généralement déjà en cache), contrairement au jour suivant
    // qui peut dépasser l'horizon SHOM et provoquer une erreur HTTP 400.
    const firstDate = new Date(`${first}T00:00:00`);
    const totalSpan = Math.round(
      (new Date(`${last}T00:00:00`).getTime() - firstDate.getTime()) / 86400000
    ) + 1;

    // SHOM limite duration à 7 jours. Une recherche étendue de la prochaine
    // ouverture est donc découpée en lots compatibles. Un éventuel reliquat
    // d'un jour est regroupé avec le jour qui le précède.
    for (let offset = 0; offset < totalSpan; offset += SHOM_MAX_DURATION_DAYS) {
      const remaining = totalSpan - offset;
      const isSingleDayRemainder = remaining === 1;
      const fetchStart = addDays(firstDate, offset - (isSingleDayRemainder ? 1 : 0));
      const duration = isSingleDayRemainder
        ? 2
        : Math.min(SHOM_MAX_DURATION_DAYS, remaining);
      await fetchShomSpan(
        formatDateKey(fetchStart),
        duration
      );
    }
    // Vérifier que tout est bien arrivé
    return missing.every(
      (k) => getCached<ShomDayRaw>(shomDayCacheKey(k), SHOM_CACHE_TTL_MIN) !== null
    );
  } catch {
    // Ne pas réessayer pendant 5 minutes (proxy absent en hébergement statique)
    shomUnavailableUntil = Date.now() + 5 * 60 * 1000;
    return false;
  }
}

function parseShomDay(dayKey: string, raw: ShomDayRaw): {
  events: TideEvent[];
  curve: HourlyTideData[];
} {
  const events: TideEvent[] = [];
  for (const [type, time, height, coef] of raw.hlt) {
    if (time === '--:--') continue; // "tide.none"
    const h = parseFloat(height);
    if (!Number.isFinite(h)) continue;
    const parsedCoef = parseInt(coef, 10);
    events.push({
      time: new Date(`${dayKey}T${time}:00`),
      type: type === 'tide.high' ? 'PM' : 'BM',
      height: h,
      coefficient: Number.isFinite(parsedCoef) ? parsedCoef : undefined,
    });
  }
  const curve: HourlyTideData[] = raw.wl.map(([time, h]) => ({
    time: new Date(`${dayKey}T${time}`),
    height: h,
  }));
  return { events, curve };
}

/**
 * Charge les données SHOM couvrant [date - 1, date + futureDays]. Le jour
 * précédent est nécessaire pour les fenêtres à cheval sur minuit.
 */
async function getShomRange(date: Date, futureDays = 1): Promise<{
  events: TideEvent[];
  curve: HourlyTideData[];
} | null> {
  const start = addDays(date, -1);
  const dayCount = futureDays + 2;
  const ok = await ensureShomDays(start, dayCount);
  if (!ok) return null;

  const events: TideEvent[] = [];
  const curve: HourlyTideData[] = [];
  for (let i = 0; i < dayCount; i++) {
    const key = formatDateKey(addDays(start, i));
    const raw = getCached<ShomDayRaw>(shomDayCacheKey(key), SHOM_CACHE_TTL_MIN);
    if (!raw) return null;
    const parsed = parseShomDay(key, raw);
    events.push(...parsed.events);
    curve.push(...parsed.curve);
  }
  events.sort((a, b) => a.time.getTime() - b.time.getTime());
  curve.sort((a, b) => a.time.getTime() - b.time.getTime());
  return { events, curve };
}

// ============================================================
// Source de repli : Open-Meteo Marine
// ============================================================

interface OpenMeteoRangeRaw {
  times: number[];
  heights: (number | null)[];
}

function isValidOpenMeteoRangeRaw(value: unknown): value is OpenMeteoRangeRaw {
  if (!value || typeof value !== 'object') return false;
  const { times, heights } = value as { times?: unknown; heights?: unknown };
  return (
    Array.isArray(times) &&
    Array.isArray(heights) &&
    times.length > 0 &&
    times.length === heights.length &&
    times.every((t: unknown) => typeof t === 'number' && Number.isFinite(t)) &&
    heights.every((h: unknown) => h === null || (typeof h === 'number' && Number.isFinite(h)))
  );
}

async function getOpenMeteoRange(date: Date, futureDays = 1): Promise<{
  events: TideEvent[];
  curve: HourlyTideData[];
} | null> {
  const startKey = formatDateKey(addDays(date, -1));
  const endKey = formatDateKey(addDays(date, futureDays));
  const cacheKey = `om-range-v4-${startKey}-${endKey}`;
  const legacyCacheKey = `om-range-v3-${startKey}-${endKey}`;

  const cached = getCached<unknown>(cacheKey, 30);
  let raw: OpenMeteoRangeRaw | null = isValidOpenMeteoRangeRaw(cached) ? cached : null;
  if (cached !== null && raw === null) {
    try {
      localStorage.removeItem(cacheKey);
    } catch {
      // Ignorer les erreurs de localStorage
    }
  }
  if (!raw) {
    try {
      localStorage.removeItem(legacyCacheKey);
    } catch {
      // Ignorer les erreurs de localStorage
    }
    try {
      const url =
        `https://marine-api.open-meteo.com/v1/marine?latitude=48.8167&longitude=-3.45` +
        `&hourly=sea_level_height_msl&timezone=Europe%2FParis&timeformat=unixtime` +
        `&start_date=${startKey}&end_date=${endKey}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error('API marine indisponible');
      const json = await response.json();
      if (json.hourly_units?.time && json.hourly_units.time !== 'unixtime') {
        throw new Error('Format horaire Open-Meteo inattendu');
      }
      const candidate = {
        times: json.hourly?.time,
        heights: json.hourly?.sea_level_height_msl,
      };
      if (!isValidOpenMeteoRangeRaw(candidate)) throw new Error('vide');
      raw = candidate;
      setCache(cacheKey, raw);
    } catch {
      return null;
    }
  }

  // Instants exacts (secondes Unix UTC) fournis par Open-Meteo et hauteurs au zéro hydrographique.
  // Une heure sans hauteur reste absente (null) au lieu d'être remplacée par 0 m.
  const hourly: ExtremaPoint[] = raw.times.map((t, i) => {
    const rawHeight = raw.heights[i];
    return {
      time: new Date(t * 1000 + OM_TIME_SHIFT_MIN * 60 * 1000),
      height: isValidHeight(rawHeight) ? rawHeight + OM_HEIGHT_OFFSET : null,
    };
  });

  // PM/BM par extrema locaux (paliers reconnus une seule fois au milieu,
  // extrema isolés affinés par interpolation parabolique)
  const events = extractExtrema(hourly, true);
  if (events.length < 2) return null;

  // Courbe au pas de 5 min par interpolation sinusoïdale sur les demi-cycles complets
  const curve = buildCurveFromEvents(events);
  return { events, curve };
}

// ============================================================
// Dernier recours : journée type embarquée
// ============================================================

function getMockRange(date: Date, futureDays = 1): { events: TideEvent[]; curve: HourlyTideData[] } {
  const hourly: HourlyTideData[] = [];
  for (let dayOffset = -1; dayOffset <= futureDays; dayOffset++) {
    hourly.push(...generateMockDataForDate(addDays(date, dayOffset)));
  }
  const events = detectPMBM(hourly);
  const curve = buildCurveFromEvents(events);
  return { events, curve };
}

// ============================================================
// Pression atmosphérique (Open-Meteo Weather)
// ============================================================

export async function fetchPressureRange(start: Date, end: Date): Promise<PressureForecast> {
  const startKey = formatDateKey(start);
  const endKey = formatDateKey(end);
  const cacheKey = `pressure-range-v3-${startKey}-${endKey}`;
  type RawPressure = { times: number[]; pressures: (number | null)[]; fetchedAt: number };
  let raw = getCached<RawPressure>(cacheKey, 30);
  const fromCache = raw !== null;
  try {
    if (!raw) {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=48.8167&longitude=-3.45` +
        `&hourly=pressure_msl&timezone=Europe%2FParis&timeformat=unixtime` +
        `&start_date=${startKey}&end_date=${endKey}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('API météo indisponible');
      const json = await response.json();
      raw = { times: json.hourly?.time ?? [], pressures: json.hourly?.pressure_msl ?? [], fetchedAt: Date.now() };
    }
    const pressures = raw.pressures;
    const points = raw.times.flatMap((t, i) => {
      const p = pressures[i];
      return Number.isFinite(t) && typeof p === 'number' && Number.isFinite(p) && p >= 850 && p <= 1100
        ? [{ time: new Date(t * 1000), pressure: p }] : [];
    }).sort((a, b) => a.time.getTime() - b.time.getTime());
    if (!points.length) throw new Error('Prévision de pression vide');
    // Ne pas renouveler artificiellement l'âge du cache lors d'une lecture.
    if (!fromCache) setCache(cacheKey, raw);
    return { points, fetchedAt: new Date(raw.fetchedAt) };
  } catch {
    return { points: [], fetchedAt: null };
  }
}

/** Interpolation entre deux heures ; aucune extrapolation ni pression fictive. */
export function getPressureAt(points: HourlyPressure[], time: Date): number | null {
  const t = time.getTime();
  let lo = 0;
  let hi = points.length - 1;
  if (hi < 0 || t < points[lo].time.getTime() || t > points[hi].time.getTime()) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time.getTime() <= t) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  if (t === a.time.getTime()) return a.pressure;
  if (t === b.time.getTime()) return b.pressure;
  const span = b.time.getTime() - a.time.getTime();
  if (span <= 0 || span > 3600000) return null;
  return a.pressure + (b.pressure - a.pressure) * (t - a.time.getTime()) / span;
}

/** Une météo trouée laisse le cycle entier non corrigé pour éviter un saut de hauteur. */
function pressureCoverage(curve: HourlyTideData[], events: TideEvent[], forecast: PressureForecast) {
  const bounds = [curve[0]?.time, ...events.filter(e => e.type === 'BM').map(e => e.time), curve.at(-1)?.time]
    .filter((t): t is Date => !!t)
    .map(t => t.getTime()).sort((a, b) => a - b);
  const missing = [...curve, ...events].filter(p => getPressureAt(forecast.points, p.time) === null);
  const unavailable = bounds.slice(1).flatMap((end, i) =>
    missing.some(p => p.time.getTime() >= bounds[i] && p.time.getTime() <= end)
      ? [{ start: bounds[i], end }] : []);
  return (time: Date) => !unavailable.some(r => time.getTime() >= r.start && time.getTime() <= r.end);
}

// ============================================================
// Détection PM/BM (utilisée par le repli et les données mock)
// ============================================================

interface ExtremaPoint {
  time: Date;
  height: number | null;
}

function isValidHeight(height: number | null | undefined): height is number {
  return typeof height === 'number' && Number.isFinite(height);
}

/**
 * Détecte les pleines et basses mers sur une série ordonnée de hauteurs.
 * Un palier de deux valeurs consécutives égales (ou plus) n'est compté qu'une
 * seule fois, placé au milieu du palier, et uniquement s'il s'agit d'un vrai
 * sommet ou creux (un palier en cours de montée ou de descente est ignoré).
 * Les heures sans hauteur (null ou non finies) sont ignorées et aucun extremum
 * qui touche un trou n'est retenu.
 */
function extractExtrema(
  points: ReadonlyArray<ExtremaPoint>,
  parabolicRefinement: boolean
): TideEvent[] {
  const events: TideEvent[] = [];
  let start = 0;

  while (start < points.length) {
    const level = points[start].height;
    if (!isValidHeight(level)) {
      start++;
      continue;
    }

    let end = start;
    while (end + 1 < points.length && points[end + 1].height === level) {
      end++;
    }

    if (start > 0 && end < points.length - 1) {
      const before = points[start - 1].height;
      const after = points[end + 1].height;
      if (isValidHeight(before) && isValidHeight(after)) {
        const isMax = level > before && level > after;
        const isMin = level < before && level < after;

        if (isMax || isMin) {
          const type: 'PM' | 'BM' = isMax ? 'PM' : 'BM';
          if (parabolicRefinement && start === end) {
            const denom = before - 2 * level + after;
            const offset = denom !== 0 ? (0.5 * (before - after)) / denom : 0;
            events.push({
              time: new Date(points[start].time.getTime() + offset * 3600 * 1000),
              type,
              height: level - 0.25 * (before - after) * offset,
            });
          } else {
            const midMs = (points[start].time.getTime() + points[end].time.getTime()) / 2;
            events.push({
              time: new Date(midMs),
              type,
              height: level,
            });
          }
        }
      }
    }

    start = end + 1;
  }

  return events;
}

export function detectPMBM(
  heights: ReadonlyArray<{ time: Date; height: number | null }>
): TideEvent[] {
  const events = extractExtrema(heights, false);
  events.sort((a, b) => a.time.getTime() - b.time.getTime());
  return events;
}

// ============================================================
// Coefficient de marée (approximation locale)
// ============================================================

/**
 * Approximation du coefficient à partir du semi-marnage de Perros-Guirec,
 * calibrée sur les coefficients officiels SHOM (±2 points sur coef 49 → 93).
 * Utilisée seulement quand le coefficient officiel n'est pas disponible.
 */
export function calculateCoefficient(pmHeight: number, bmHeight: number): number {
  return (((pmHeight - bmHeight) / 2) / PERROS_HEIGHT_UNIT) * 100;
}

// ============================================================
// Interpolation sinusoidale (repli quand pas de courbe SHOM)
// ============================================================

export function interpolateHeight(
  bm: TideEvent,
  pm: TideEvent,
  targetTime: Date
): number {
  const T = (pm.time.getTime() - bm.time.getTime()) / (1000 * 60 * 60);
  const t = (targetTime.getTime() - bm.time.getTime()) / (1000 * 60 * 60);
  if (T <= 0) return bm.height;
  const M = pm.height - bm.height;
  const clampedT = Math.max(0, Math.min(T, t));
  return bm.height + (M / 2) * (1 - Math.cos((Math.PI * clampedT) / T));
}

function interpolateHeightDesc(
  pm: TideEvent,
  bm: TideEvent,
  targetTime: Date
): number {
  const T = (bm.time.getTime() - pm.time.getTime()) / (1000 * 60 * 60);
  const t = (targetTime.getTime() - pm.time.getTime()) / (1000 * 60 * 60);
  if (T <= 0) return pm.height;
  const M = pm.height - bm.height;
  const clampedT = Math.max(0, Math.min(T, t));
  return pm.height - (M / 2) * (1 - Math.cos((Math.PI * clampedT) / T));
}

interface TimeGap {
  start: number;
  end: number;
}

/** Durée maximale d'un demi-cycle normal (BM <-> PM) ; au-delà, au moins une marée manque. */
const MAX_HALF_CYCLE_MS = 9 * 3600 * 1000;

function isUncoveredEventSpan(start: TideEvent, end: TideEvent): boolean {
  return (
    start.type === end.type ||
    end.time.getTime() - start.time.getTime() > MAX_HALF_CYCLE_MS
  );
}

/**
 * Intervalles entre deux extrema consécutifs qui ne forment pas un demi-cycle
 * valide (même type PM -> PM / BM -> BM, ou écart > 9 h signalant au moins
 * deux marées manquantes), où aucune hauteur intermédiaire ne doit être inventée.
 */
function getUncoveredEventGaps(events: readonly TideEvent[]): TimeGap[] {
  const gaps: TimeGap[] = [];
  for (let i = 0; i < events.length - 1; i++) {
    if (isUncoveredEventSpan(events[i], events[i + 1])) {
      const start = events[i].time.getTime();
      const end = events[i + 1].time.getTime();
      if (end > start) {
        gaps.push({ start, end });
      }
    }
  }
  return gaps;
}

function spansUncoveredGap(
  gaps: readonly TimeGap[],
  startMs: number,
  endMs: number
): boolean {
  return gaps.some((gap) => startMs < gap.end && endMs > gap.start);
}

function buildCurveFromEvents(events: TideEvent[]): HourlyTideData[] {
  if (events.length < 2) return [];
  const curve: HourlyTideData[] = [];
  const start = events[0].time.getTime();
  const end = events[events.length - 1].time.getTime();
  for (let t = start; t <= end; t += 5 * 60 * 1000) {
    const time = new Date(t);
    const height = getInterpolatedHeight(events, time);
    if (height !== null) {
      curve.push({ time, height });
    }
  }
  return curve;
}

export function getInterpolatedHeight(
  events: TideEvent[],
  targetTime: Date
): number | null {
  if (events.length < 2) return null;
  const targetMs = targetTime.getTime();
  for (let i = 0; i < events.length - 1; i++) {
    const start = events[i];
    const end = events[i + 1];
    const startMs = start.time.getTime();
    const endMs = end.time.getTime();
    if (targetMs >= startMs && targetMs <= endMs) {
      if (isUncoveredEventSpan(start, end)) {
        // Cycle incomplet (même type ou écart > 9 h) : bornes connues, intervalle non couvert.
        if (targetMs === startMs) return start.height;
        if (targetMs === endMs) return end.height;
        return null;
      }
      if (start.type === 'BM' && end.type === 'PM') {
        return interpolateHeight(start, end, targetTime);
      }
      if (start.type === 'PM' && end.type === 'BM') {
        return interpolateHeightDesc(start, end, targetTime);
      }
      return null;
    }
  }
  return null;
}

// ============================================================
// Interpolation linéaire sur la courbe (précis avec le pas de 5 min SHOM)
// ============================================================

export function getCurveHeight(
  curve: HourlyTideData[],
  targetTime: Date,
  events: readonly TideEvent[] = []
): number | null {
  const t = targetTime.getTime();
  if (curve.length < 2) return null;
  if (t < curve[0].time.getTime() || t > curve[curve.length - 1].time.getTime()) {
    return null;
  }
  // Recherche dichotomique du segment encadrant
  let lo = 0;
  let hi = curve.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve[mid].time.getTime() <= t) lo = mid;
    else hi = mid;
  }
  const a = curve[lo];
  const b = curve[hi];
  if (t === a.time.getTime()) return a.height;
  if (t === b.time.getTime()) return b.height;
  const gaps = getUncoveredEventGaps(events);
  if (spansUncoveredGap(gaps, a.time.getTime(), b.time.getTime())) {
    return null;
  }
  const span = b.time.getTime() - a.time.getTime();
  if (span <= 0) return a.height;
  const frac = (t - a.time.getTime()) / span;
  return a.height + (b.height - a.height) * frac;
}

/** Instant où la courbe croise `target` entre deux points (interp. linéaire) */
function crossingTime(
  a: HourlyTideData,
  b: HourlyTideData,
  target: number
): Date {
  const span = b.height - a.height;
  const frac = span !== 0 ? (target - a.height) / span : 0;
  return new Date(
    a.time.getTime() + frac * (b.time.getTime() - a.time.getTime())
  );
}

/** Premier croisement descendant de `target` après `from`, sans traverser un trou. */
function findDescendingCrossing(
  curve: HourlyTideData[],
  from: Date,
  target: number,
  gaps: readonly TimeGap[] = []
): Date | null {
  const fromMs = from.getTime();
  let seenAfterFrom = false;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (b.time.getTime() <= fromMs) continue;
    if (spansUncoveredGap(gaps, Math.max(fromMs, a.time.getTime()), b.time.getTime())) {
      return null;
    }
    if (a.height >= target && b.height < target) {
      return crossingTime(a, b, target);
    }
    // Si une PM dépasse le seuil de moins d'un millimètre, la courbe au pas
    // de 5 min peut rester sous `target` de part et d'autre de la PM : sans
    // trou et tant que la courbe continue après `from`, on ferme à `from`.
    if (!seenAfterFrom && a.height < target && b.height < target) {
      return from;
    }
    seenAfterFrom = true;
  }
  return null;
}

// ============================================================
// Recherche de croisement sinusoïdal (conservé pour compatibilité)
// ============================================================

export function findCrossingHeight(
  bm: TideEvent,
  pm: TideEvent,
  targetHeight: number
): Date | null {
  const minH = Math.min(bm.height, pm.height);
  const maxH = Math.max(bm.height, pm.height);
  if (targetHeight < minH || targetHeight > maxH) return null;

  let low = bm.time.getTime();
  let high = pm.time.getTime();
  for (let iter = 0; iter < 50; iter++) {
    const mid = (low + high) / 2;
    const h = interpolateHeight(bm, pm, new Date(mid));
    if (Math.abs(h - targetHeight) < 0.001) return new Date(mid);
    if (h < targetHeight) low = mid;
    else high = mid;
  }
  return new Date((low + high) / 2);
}

// ============================================================
// Calcul des fenêtres d'ouverture (règles de l'automate)
// ============================================================

/**
 * Fenêtres d'ouverture calculées sur la courbe de hauteur d'eau.
 *
 * - Ouverture : croisement montant de 7.30 m.
 * - Fermeture, selon la PM du cycle et son coefficient :
 *   - PM ≤ 7.6 m            → fermeture à la PM (pas de seuil descendant) ;
 *   - PM > 7.6 m, coef < 70 → croisement descendant de 7.60 m ;
 *   - PM > 7.6 m, coef ≥ 70 → croisement descendant de 8.00 m,
 *                              ou à la PM si celle-ci reste sous 8.00 m.
 */
function calculateWindowsFromCurve(
  curve: HourlyTideData[],
  events: TideEvent[]
): TideWindow[] {
  const windows: TideWindow[] = [];
  const gaps = getUncoveredEventGaps(events);
  let lastClose = -Infinity;

  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (spansUncoveredGap(gaps, a.time.getTime(), b.time.getTime())) continue;
    if (!(a.height < GATE_OPEN_HEIGHT && b.height >= GATE_OPEN_HEIGHT)) continue;

    const openTime = crossingTime(a, b, GATE_OPEN_HEIGHT);
    if (openTime.getTime() <= lastClose) continue;

    // PM du cycle = premier événement PM après l'ouverture, dans le même tronçon couvert
    const pm = events.find(
      (e) => e.type === 'PM' && e.time.getTime() >= openTime.getTime()
    );
    if (!pm) continue; // bord de l'intervalle de données : cycle incomplet
    if (spansUncoveredGap(gaps, openTime.getTime(), pm.time.getTime())) continue;

    // Coefficient du cycle : officiel SHOM si présent, sinon approximation
    let coef = pm.coefficient;
    if (coef === undefined) {
      const bmAround = events.find(
        (e) =>
          e.type === 'BM' &&
          Math.abs(e.time.getTime() - pm.time.getTime()) < MAX_HALF_CYCLE_MS &&
          !spansUncoveredGap(
            gaps,
            Math.min(e.time.getTime(), pm.time.getTime()),
            Math.max(e.time.getTime(), pm.time.getTime())
          )
      );
      coef = bmAround
        ? Math.round(calculateCoefficient(pm.height, bmAround.height))
        : COEF_THRESHOLD;
    }

    let closeTime: Date | null;
    if (pm.height <= GATE_CLOSE_LOW) {
      closeTime = pm.time;
    } else if (coef < COEF_THRESHOLD) {
      closeTime = findDescendingCrossing(curve, pm.time, GATE_CLOSE_LOW, gaps);
    } else if (pm.height > GATE_CLOSE_HIGH) {
      closeTime = findDescendingCrossing(curve, pm.time, GATE_CLOSE_HIGH, gaps);
    } else {
      closeTime = pm.time;
    }
    if (!closeTime) continue; // descente absente (trou ou bord) : cycle incomplet

    if (closeTime.getTime() > openTime.getTime()) {
      windows.push({
        openTime,
        closeTime,
        durationMinutes: (closeTime.getTime() - openTime.getTime()) / 60000,
      });
      lastClose = closeTime.getTime();
    }
  }

  return windows;
}

/**
 * Version historique basée sur les événements PM/BM et l'interpolation
 * sinusoïdale. Conservée pour compatibilité ; le pipeline principal passe
 * par la courbe SHOM (calculateWindowsFromCurve).
 */
export function calculateWindows(events: TideEvent[]): TideWindow[] {
  const curve = buildCurveFromEvents(events);
  if (curve.length < 2) return [];
  return calculateWindowsFromCurve(curve, events);
}

// ============================================================
// Fonction principale
// ============================================================

export async function getTideDataForDate(
  date: Date,
  pressureMode: PressureMode = 'auto',
  futureDays = 1,
  sharedPressure?: PressureForecast
): Promise<TideData> {
  // 1. Source de données : SHOM → Open-Meteo → mock
  let source: TideSource = 'shom';
  let range = await getShomRange(date, futureDays);
  if (!range) {
    source = 'openmeteo';
    range = await getOpenMeteoRange(date, futureDays);
  }
  if (!range) {
    source = 'mock';
    range = getMockRange(date, futureDays);
  }

  // 2. Pression horaire sur tout l'horizon, avec une journée supplémentaire
  // pour interpoler la dernière heure et les fenêtres à cheval sur minuit.
  const forecast = sharedPressure ?? await fetchPressureRange(addDays(date, -1), addDays(date, futureDays + 1));
  const covered = pressureCoverage(range.curve, range.events, forecast);
  const correctionAt = (time: Date): number => {
    // Le modèle marin inclut déjà le baromètre inverse (documentation Open-Meteo).
    // Le bouton et la simulation ne rajoutent rien à ces hauteurs de secours.
    if (source !== 'shom') return 0;
    if (typeof pressureMode === 'number') return Number.isFinite(pressureMode) ? pressureMode : 0;
    const p = getPressureAt(forecast.points, time);
    return p !== null && covered(time) ? getPressureCorrection(p) : 0;
  };
  const events = range.events.map((e) => ({ ...e, height: e.height + correctionAt(e.time) }));
  const curve = range.curve.map((p) => ({ ...p, height: p.height + correctionAt(p.time) }));

  // 3. Fenêtres d'ouverture sur l'ensemble de l'intervalle chargé
  const allWindows = calculateWindowsFromCurve(curve, events);

  // 4. Restriction au jour demandé (jour calendaire local)
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = addDays(dayStart, 1);

  const dayEvents = events.filter((e) => isSameLocalDay(e.time, date));
  const dayReversals = calculateTideReversals(events, date);
  const dayWindows = allWindows.filter(
    (w) => w.closeTime.getTime() > dayStart.getTime() && w.openTime.getTime() < dayEnd.getTime()
  );
  const dayCurve = curve.filter(
    (p) => p.time.getTime() >= dayStart.getTime() && p.time.getTime() < dayEnd.getTime()
  );

  // 5. Coefficient du jour : officiel SHOM si disponible
  const pmEvents = dayEvents.filter((e) => e.type === 'PM');
  const bmEvents = dayEvents.filter((e) => e.type === 'BM');
  const official = pmEvents.find((e) => e.coefficient !== undefined)?.coefficient;
  const coefficient = official ?? (pmEvents.length > 0 && bmEvents.length > 0
    ? Math.round(calculateCoefficient(pmEvents[0].height, bmEvents[0].height))
    : null);

  // 6. Pression prévue à l'instant affiché, provenance et couverture météo.
  const now = new Date();
  const noon = new Date(dayStart);
  noon.setHours(12);
  const refTime = isSameLocalDay(now, date) ? now : noon;
  const pressure = getPressureAt(forecast.points, refTime);
  const correction = correctionAt(refTime);
  // Inclut l'horizon de la prochaine ouverture, pas seulement aujourd'hui.
  const relevantPoints = range.curve.filter(p => p.time >= dayStart);
  const coveredCount = relevantPoints.filter(p => covered(p.time) && getPressureAt(forecast.points, p.time) !== null).length;
  const pressureStatus: PressureStatus = source === 'openmeteo' ? 'included'
    : source === 'mock' ? 'unavailable'
    : pressureMode === 0 ? 'disabled'
    : typeof pressureMode === 'number' ? 'simulation'
    : coveredCount === 0 ? 'unavailable'
    : coveredCount < relevantPoints.length ? 'partial' : 'applied';

  // 7. État courant
  const currentHeight =
    getCurveHeight(curve, now, events) ?? getInterpolatedHeight(events, now);
  const nowMs = now.getTime();
  const isOpen = allWindows.some(
    (w) => nowMs >= w.openTime.getTime() && nowMs <= w.closeTime.getTime()
  );

  let nextEvent: { type: 'open' | 'close'; time: Date } | null = null;
  const nextWindow =
    allWindows.find((w) => w.openTime.getTime() > nowMs) ?? null;

  // Une ouverture peut déborder sur le jour voisin, même si sa PM est connue.
  const margin = 6 * 60 * 60 * 1000;
  const gaps = getUncoveredEventGaps(events);
  const first = events[0]?.time.getTime() ?? Infinity;
  const last = events.at(-1)?.time.getTime() ?? -Infinity;
  const incomplete = (start: number, end: number) =>
    source !== 'mock' && (start < first || end > last || spansUncoveredGap(gaps, start, end));
  const dayIncomplete = incomplete(dayStart.getTime() - margin, dayEnd.getTime() + margin);
  const stateUncertain = !isOpen && incomplete(nowMs - margin, nowMs + margin);
  const nextWindowUncertain = incomplete(nowMs, nextWindow?.openTime.getTime() ?? last);

  for (const w of allWindows) {
    if (w.openTime.getTime() > nowMs) {
      if (!nextEvent || w.openTime.getTime() < nextEvent.time.getTime()) {
        nextEvent = { type: 'open', time: w.openTime };
      }
    }
    if (w.closeTime.getTime() > nowMs && w.openTime.getTime() <= nowMs) {
      if (!nextEvent || w.closeTime.getTime() < nextEvent.time.getTime()) {
        nextEvent = { type: 'close', time: w.closeTime };
      }
    }
  }

  return {
    events: dayEvents,
    reversals: dayReversals,
    windows: dayWindows,
    coefficient,
    dayIncomplete,
    stateUncertain,
    nextWindowUncertain,
    currentHeight,
    isOpen,
    nextEvent,
    nextWindow,
    pressure: pressure === null ? null : Math.round(pressure * 10) / 10,
    pressureCorrection: correction,
    pressureStatus,
    pressureUpdatedAt: forecast.fetchedAt,
    source,
    curve: dayCurve,
  };
}

/**
 * Données pour plusieurs jours consécutifs (page Prévisions).
 * Pré-charge l'intervalle SHOM en une seule requête puis calcule jour par jour.
 */
export async function getTideDataForDates(
  start: Date,
  count: number,
  pressureMode: PressureMode = 'auto'
): Promise<TideData[]> {
  // Pré-remplissage du cache : [start - 1, start + count] en un seul appel
  await ensureShomDays(addDays(start, -1), count + 2);
  const forecast = await fetchPressureRange(addDays(start, -1), addDays(start, count + 1));

  const results: TideData[] = [];
  for (let i = 0; i < count; i++) {
    results.push(await getTideDataForDate(addDays(start, i), pressureMode, 1, forecast));
  }
  return results;
}

// ============================================================
// Helpers pour les composants
// ============================================================

export function getNextTideEvent(events: TideEvent[]): TideEvent | null {
  const now = Date.now();
  for (const e of events) {
    if (e.time.getTime() > now) return e;
  }
  return events[events.length - 1] ?? null;
}

export function getPressureCorrection(pressure: number): number {
  return -((pressure - 1013.25) * 0.01);
}

export function formatDuration(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = Math.floor(totalMinutes % 60);
  return `${h}h${String(m).padStart(2, '0')}`;
}
