import { useState, useEffect, useCallback, useMemo, useRef, type CSSProperties } from 'react';
import { motion } from 'framer-motion';
import {
  Waves,
  ArrowUpDown,
  Gauge,
  Clock,
  ArrowUp,
  ArrowDown,
  Lock,
  Unlock,
  RefreshCw,
  RotateCcw,
  AlertTriangle,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ReferenceDot,
  ReferenceArea,
} from 'recharts';
import { format } from 'date-fns';
import { fr } from 'date-fns/locale';
import Layout from '@/components/Layout';
import PressureNotice from '@/components/PressureNotice';
import {
  getTideDataForDate,
  getPressureCorrection,
  getCurveHeight,
  getInterpolatedHeight,
  GATE_OPEN_HEIGHT,
} from '@/lib/tideEngine';
import type {
  TideData,
  TideEvent,
  TideReversal,
  TideWindow,
  HourlyTideData,
} from '@/lib/tideEngine';

// ============================================================
// Animation helpers
// ============================================================

const easeSmooth = [0.22, 1, 0.36, 1] as [number, number, number, number];

const cardVariants = {
  hidden: { opacity: 0, y: 20 },
  visible: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: {
      delay: i * 0.08,
      duration: 0.5,
      ease: easeSmooth,
    },
  }),
};

// ============================================================
// Formatting helpers
// ============================================================

function fmtTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function fmtDate(date: Date): string {
  return format(date, 'EEEE d MMMM yyyy', { locale: fr });
}

function fmtOpeningDate(date: Date): string {
  return format(date, "EEEE d MMMM 'à' HH:mm", { locale: fr });
}

// ============================================================
// Section 1: Status Card
// ============================================================

interface StatusCardProps {
  tideData: TideData;
  onRefresh: () => void;
  isLoading: boolean;
}

function CountdownTimer({ targetTime, label }: { targetTime: Date; label: string }) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const iv = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(iv);
  }, []);

  const remaining = Math.max(0, targetTime.getTime() - Date.now());
  const h = Math.floor(remaining / (1000 * 60 * 60));
  const m = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60));
  const s = Math.floor((remaining % (1000 * 60)) / 1000);

  return (
    <div className="mt-4">
      <p className="font-mono-label text-text-muted mb-1">{label}</p>
      <div className="flex items-center gap-1.5">
        <div className="flex gap-1">
          {[
            { value: h, label: 'h' },
            { value: m, label: 'm' },
            { value: s, label: 's' },
          ].map((unit, idx) => (
            <div key={idx} className="flex items-center gap-1">
              <div className="bg-bg-tertiary rounded-md px-2 py-1.5 min-w-[42px] text-center">
                <span className="font-mono text-2xl font-medium text-accent-teal">
                  {String(unit.value).padStart(2, '0')}
                </span>
              </div>
              {idx < 2 && (
                <span className="font-mono text-text-muted text-lg">:</span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function StatusCard({ tideData, onRefresh, isLoading }: StatusCardProps) {
  const { isOpen, stateUncertain, nextWindowUncertain } = tideData;
  const nextWindow = !isOpen || nextWindowUncertain ? tideData.nextWindow : null;
  const badgeText = stateUncertain ? 'ÉTAT INCONNU' : isOpen ? 'PORTE OUVERTE' : 'PORTE FERMÉE';
  const badgeColor = stateUncertain
    ? 'text-status-warning bg-status-warning/10 border-status-warning/25'
    : isOpen
      ? 'text-status-open bg-[rgba(46,204,113,0.12)] border-[rgba(46,204,113,0.25)]'
      : 'text-status-closed bg-[rgba(231,76,60,0.12)] border-[rgba(231,76,60,0.25)]';
  const dotColor = stateUncertain ? 'bg-status-warning' : isOpen ? 'bg-status-open' : 'bg-status-closed';

  let subStatus = '';
  if (stateUncertain) {
    subStatus = 'Données incomplètes : appelez la capitainerie';
  } else if (isOpen) {
    const closeWindow = tideData.windows.find(
      (w) =>
        Date.now() >= w.openTime.getTime() &&
        Date.now() <= w.closeTime.getTime()
    );
    subStatus = closeWindow
      ? `Ouverte — fermeture prévue à ${fmtTime(closeWindow.closeTime)}`
      : 'Ouverte';
  } else {
    subStatus = nextWindow
      ? `Fermée — prochaine ouverture${nextWindowUncertain ? ' connue' : ''} ${fmtOpeningDate(nextWindow.openTime)}`
      : 'Fermée';
  }

  return (
    <motion.div
      custom={0}
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      className="gradient-surface rounded-2xl border border-[rgba(78,205,196,0.06)] p-6 shadow-[0_4px_24px_rgba(0,0,0,0.2)] hover:border-[rgba(78,205,196,0.12)] hover:shadow-[0_0_20px_rgba(78,205,196,0.04)] transition-all duration-300"
    >
      <div className="flex items-start justify-between mb-4">
        <div>
          <p className="font-outfit font-semibold text-xl text-text-primary mb-2">
            Porte du port
          </p>
          <div
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border ${badgeColor}`}
          >
            <span
              className={`relative flex h-2 w-2`}
            >
              <span
                className={`animate-pulse-dot absolute inline-flex h-full w-full rounded-full ${dotColor} opacity-75`}
              />
              <span
                className={`relative inline-flex rounded-full h-2 w-2 ${dotColor}`}
              />
            </span>
            <span className="font-outfit font-semibold text-sm">{badgeText}</span>
          </div>
        </div>
        <button
          onClick={onRefresh}
          disabled={isLoading}
          className="p-2 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-tertiary transition-all duration-200"
          title="Actualiser"
        >
          <RefreshCw
            className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`}
          />
        </button>
      </div>

      <div
        className={`grid gap-5 ${
          nextWindow ? 'md:grid-cols-[minmax(0,1fr)_auto] md:items-center' : ''
        }`}
      >
        <div>
          <p className="text-text-secondary text-[0.9375rem] mb-2">{subStatus}</p>

          {tideData.nextEvent && (
            <CountdownTimer
              targetTime={tideData.nextEvent.time}
              label={
                tideData.nextEvent.type === 'open'
                  ? nextWindowUncertain ? 'Ouverture connue dans' : 'Prochaine ouverture dans'
                  : 'Fermeture dans'
              }
            />
          )}
        </div>

        {nextWindowUncertain && !nextWindow && (
          <p className="text-sm text-status-warning">Données incomplètes pour la prochaine ouverture</p>
        )}
        {nextWindow && (
          <div className="md:min-w-[230px] rounded-xl border border-[rgba(46,204,113,0.18)] bg-[rgba(46,204,113,0.05)] px-4 py-3">
            <p className="font-mono-label text-status-open/80 mb-2">
              {nextWindowUncertain ? 'Prochaine ouverture connue' : 'Prochaine plage d’ouverture'}
            </p>
            <p className="mb-1 capitalize text-sm text-text-secondary">
              {format(nextWindow.openTime, 'EEEE d MMMM', { locale: fr })}
            </p>
            <div className="flex items-center gap-2 font-mono text-xl text-text-primary">
              <span>{fmtTime(nextWindow.openTime)}</span>
              <span className="text-text-muted">—</span>
              <span>{fmtTime(nextWindow.closeTime)}</span>
            </div>
            <p className="mt-1 text-xs text-text-muted">
              Ouverture → fermeture
            </p>
            {nextWindowUncertain && (
              <p className="mt-2 max-w-xs text-sm text-status-warning">
                Une ouverture plus proche est possible : données incomplètes
              </p>
            )}
          </div>
        )}
      </div>

      {/* Heure actuelle */}
      <div className="mt-4 pt-3 border-t border-[rgba(78,205,196,0.06)]">
        <div className="flex items-center gap-2">
          <Clock className="w-3.5 h-3.5 text-text-muted" />
          <span className="font-mono text-sm text-text-muted">
            {fmtTime(new Date())}
          </span>
        </div>
      </div>
    </motion.div>
  );
}

// ============================================================
// Section 2: Tide Chart
// ============================================================

interface ChartDataPoint {
  time: string;
  timeObj: Date;
  height: number | null;
  hourIndex: number;
}

function generateChartData(
  events: TideEvent[],
  curve: HourlyTideData[]
): ChartDataPoint[] {
  if (events.length < 2 && curve.length < 2) return [];

  // Interpolation linéaire sur la courbe (pas de 5 min) quand disponible,
  // sinon repli sur l'interpolation sinusoïdale entre PM/BM, sans inventer
  // de hauteur sur un cycle incomplet.
  const heightAt = (date: Date): number | null =>
    getCurveHeight(curve, date, events) ?? getInterpolatedHeight(events, date);

  const data: ChartDataPoint[] = [];
  for (let h = 0; h <= 23; h++) {
    for (let m = 0; m < 60; m += 10) {
      const date = new Date();
      date.setHours(h, m, 0, 0);
      const rawHeight = heightAt(date);
      data.push({
        time: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
        timeObj: new Date(date),
        height: rawHeight === null ? null : Math.round(rawHeight * 100) / 100,
        hourIndex: h,
      });
    }
  }

  return data;
}

/** Arrondit un horaire à la grille de 10 min du graphique (catégories X) */
function snapTimeStr(date: Date): string {
  const d = new Date(date);
  const snapped = Math.min(50, Math.round(d.getMinutes() / 10) * 10);
  d.setMinutes(snapped, 0, 0);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

interface TideChartProps {
  events: TideEvent[];
  windows: TideWindow[];
  coefficient: number | null;
  stateUncertain: boolean;
  currentHeight: number | null;
  curve: HourlyTideData[];
}

function CustomTooltip({
  stateUncertain,
  active,
  payload,
}: {
  stateUncertain: boolean;
  active?: boolean;
  payload?: Array<{ payload: ChartDataPoint }>;
}) {
  if (!active || !payload || !payload.length) return null;

  const data = payload[0].payload;
  if (data.height === null) return null;
  const isGateOpen = data.height >= GATE_OPEN_HEIGHT;

  return (
    <div className="bg-bg-secondary border border-[rgba(78,205,196,0.15)] rounded-xl px-4 py-3 shadow-xl">
      <p className="font-mono text-sm text-text-primary mb-1">{data.time}</p>
      <p className="font-mono text-sm text-accent-teal mb-1">
        {data.height.toFixed(2)} m
      </p>
      <div className="flex items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
            stateUncertain && !isGateOpen
              ? 'bg-status-warning/15 text-status-warning'
              : isGateOpen
              ? 'bg-[rgba(46,204,113,0.15)] text-status-open'
              : 'bg-[rgba(231,76,60,0.15)] text-status-closed'
          }`}
        >
          {stateUncertain && !isGateOpen ? 'État inconnu' : isGateOpen ? 'Porte ouverte' : 'Porte fermée'}
        </span>
      </div>
    </div>
  );
}

function TideChart({ events, windows, coefficient, curve, stateUncertain }: TideChartProps) {
  const chartData = useMemo(() => generateChartData(events, curve), [events, curve]);

  const pmEvents = events.filter((e) => e.type === 'PM');
  const bmEvents = events.filter((e) => e.type === 'BM');

  // Position actuelle sur le graphique
  const now = new Date();
  const currentDataPoint = chartData.find(
    (d) =>
      d.timeObj.getHours() === now.getHours() &&
      d.timeObj.getMinutes() <= now.getMinutes() + 5 &&
      d.timeObj.getMinutes() >= now.getMinutes() - 5
  );

  const showCloseLow = coefficient !== null && coefficient < 70 && pmEvents.some((pm) => pm.height > 7.6);
  const showCloseHigh = coefficient !== null && coefficient >= 70 && pmEvents.some((pm) => pm.height > 8.0);

  return (
    <motion.div
      custom={1}
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      className="gradient-surface rounded-2xl border border-[rgba(78,205,196,0.06)] p-6 shadow-[0_4px_24px_rgba(0,0,0,0.2)]"
    >
      {/* En-tête */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="font-outfit font-semibold text-xl text-text-primary">
            Marégramme
          </h3>
          <p className="text-[0.9375rem] text-text-secondary">
            {fmtDate(new Date())}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-text-muted">
          <div className="flex items-center gap-1">
            <span className="w-4 h-0.5 bg-accent-teal rounded" />
            <span>Marée montante</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-4 h-0.5 bg-accent-ocean rounded" />
            <span>Marée descendante</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-4 h-0.5 bg-status-open rounded" />
            <span>Porte ouverte</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-4 h-0.5 border-t border-dashed border-[rgba(78,205,196,0.3)]" />
            <span>Seuil 7.30m</span>
          </div>
        </div>
      </div>

      {/* Graphique */}
      <div className="w-full" style={{ height: '360px' }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={chartData}
            margin={{ top: 10, right: 20, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient id="tideGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#4ECDC4" stopOpacity={0.15} />
                <stop offset="100%" stopColor="#2196F3" stopOpacity={0.05} />
              </linearGradient>
              <pattern
                id="openHatch"
                patternUnits="userSpaceOnUse"
                width="8"
                height="8"
              >
                <path
                  d="M0,8 L8,0"
                  stroke="rgba(46,204,113,0.15)"
                  strokeWidth="1"
                />
              </pattern>
            </defs>

            <CartesianGrid
              strokeDasharray="3 3"
              stroke="rgba(78,205,196,0.04)"
              vertical={false}
            />

            <XAxis
              dataKey="time"
              interval={11}
              tick={{ fontSize: 11, fontFamily: 'JetBrains Mono', fill: '#4A5E7D' }}
              tickLine={false}
              axisLine={{ stroke: 'rgba(78,205,196,0.08)' }}
            />

            <YAxis
              domain={[1, 10]}
              tick={{ fontSize: 11, fontFamily: 'JetBrains Mono', fill: '#4A5E7D' }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => `${v}m`}
            />

            <Tooltip content={<CustomTooltip stateUncertain={stateUncertain} />} />

            {/* Zone d'ouverture */}
            {windows.map((w, i) => {
              const dayStart = new Date();
              dayStart.setHours(0, 0, 0, 0);
              const dayEnd = new Date();
              dayEnd.setHours(23, 50, 0, 0);
              const clamp = (d: Date) =>
                new Date(Math.min(Math.max(d.getTime(), dayStart.getTime()), dayEnd.getTime()));
              const openTimeStr = snapTimeStr(clamp(w.openTime));
              const closeTimeStr = snapTimeStr(clamp(w.closeTime));
              return (
                <ReferenceArea
                  key={i}
                  x1={openTimeStr}
                  x2={closeTimeStr}
                  y1={GATE_OPEN_HEIGHT}
                  y2={10}
                  fill="rgba(46,204,113,0.06)"
                  stroke="none"
                />
              );
            })}

            {/* Ligne d'ouverture 7.30m */}
            <ReferenceLine
              y={GATE_OPEN_HEIGHT}
              stroke="#2ECC71"
              strokeDasharray="4 4"
              strokeOpacity={0.6}
              label={{
                value: 'Ouverture 7.30m',
                position: 'right',
                fill: '#2ECC71',
                fontSize: 10,
                fontFamily: 'JetBrains Mono',
              }}
            />

            {/* Ligne de fermeture basse 7.60m */}
            {showCloseLow && (
              <ReferenceLine
                y={7.6}
                stroke="#E74C3C"
                strokeDasharray="4 4"
                strokeOpacity={0.6}
                label={{
                  value: 'Fermeture 7.60m',
                  position: 'right',
                  fill: '#E74C3C',
                  fontSize: 10,
                  fontFamily: 'JetBrains Mono',
                }}
              />
            )}

            {/* Ligne de fermeture haute 8.0m */}
            {showCloseHigh && (
              <ReferenceLine
                y={8.0}
                stroke="#E74C3C"
                strokeDasharray="4 4"
                strokeOpacity={0.6}
                label={{
                  value: 'Fermeture 8.0m',
                  position: 'right',
                  fill: '#E74C3C',
                  fontSize: 10,
                  fontFamily: 'JetBrains Mono',
                }}
              />
            )}

            {/* Points PM */}
            {pmEvents.map((pm, i) => {
              const timeStr = fmtTime(pm.time);
              return (
                <ReferenceDot
                  key={`pm-${i}`}
                  x={snapTimeStr(pm.time)}
                  y={pm.height}
                  r={8}
                  fill="#4ECDC4"
                  stroke="#0F1D32"
                  strokeWidth={2}
                  label={{
                    value: `PM ${timeStr} — ${pm.height.toFixed(1)}m`,
                    position: 'top',
                    fill: '#4ECDC4',
                    fontSize: 10,
                    fontFamily: 'JetBrains Mono',
                  }}
                />
              );
            })}

            {/* Points BM */}
            {bmEvents.map((bm, i) => {
              const timeStr = fmtTime(bm.time);
              return (
                <ReferenceDot
                  key={`bm-${i}`}
                  x={snapTimeStr(bm.time)}
                  y={bm.height}
                  r={8}
                  fill="#2196F3"
                  stroke="#0F1D32"
                  strokeWidth={2}
                  label={{
                    value: `BM ${timeStr} — ${bm.height.toFixed(1)}m`,
                    position: 'bottom',
                    fill: '#2196F3',
                    fontSize: 10,
                    fontFamily: 'JetBrains Mono',
                  }}
                />
              );
            })}

            {/* Indicateur temps réel */}
            {currentDataPoint && (
              <ReferenceLine
                x={currentDataPoint.time}
                stroke="#FFD166"
                strokeOpacity={0.7}
                strokeWidth={1}
              />
            )}

            <Area
              type="monotone"
              dataKey="height"
              stroke="#4ECDC4"
              strokeWidth={2}
              fill="url(#tideGradient)"
              animationDuration={1200}
              animationEasing="ease-out"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </motion.div>
  );
}

// ============================================================
// Section 3: Metrics Row
// ============================================================

interface MetricsRowProps {
  tideData: TideData;
  pressureEnabled: boolean;
  onTogglePressure: () => void;
}

function MetricsRow({
  tideData,
  pressureEnabled,
  onTogglePressure,
}: MetricsRowProps) {
  const { events, coefficient, pressure, pressureCorrection } = tideData;

  // Marnage
  const marnage = useMemo(() => {
    const pms = events.filter((e) => e.type === 'PM');
    const bms = events.filter((e) => e.type === 'BM');
    if (pms.length > 0 && bms.length > 0) {
      return pms[0].height - bms[0].height;
    }
    return null;
  }, [events]);

  // Type de marée — un coefficient par marée haute (ex : "49 / 52")
  const isViveEau = coefficient !== null && coefficient > 70;
  const coefColor = isViveEau ? 'text-sun-gold' : 'text-accent-teal';
  const coefLabel = coefficient === null ? '' : isViveEau ? 'Vive-eau' : 'Morte-eau';
  const dayCoefs = events
    .filter((e) => e.type === 'PM' && e.coefficient !== undefined)
    .map((e) => e.coefficient);
  const coefValue = dayCoefs.length > 0 ? dayCoefs.join(' / ') : String(coefficient ?? '—');

  // Label du prochain événement
  const getNextLabel = (): { text: string; color: string } => {
    if (!tideData.nextEvent) return { text: '—', color: 'text-text-muted' };
    if (tideData.nextEvent.type === 'open')
      return { text: 'Ouverture', color: 'text-status-open' };
    return { text: 'Fermeture', color: 'text-status-closed' };
  };

  const nextLabel = getNextLabel();

  const metrics = [
    {
      label: 'COEFFICIENT',
      value: coefValue,
      sub: coefLabel,
      color: coefColor,
      icon: <Waves className="w-5 h-5 text-text-muted" />,
    },
    {
      label: 'MARNAGE',
      value: marnage === null ? '—' : `${marnage.toFixed(1)}m`,
      sub: "Hauteur d'eau max \u2212 min",
      color: 'text-accent-teal',
      icon: <ArrowUpDown className="w-5 h-5 text-text-muted" />,
    },
    {
      label: 'PRESSION',
      value: pressure === null ? 'Indisponible' : `${pressure} hPa`,
      sub:
        tideData.pressureStatus === 'included' ? 'Effet déjà inclus au modèle'
        : pressureCorrection !== 0
          ? `${tideData.pressureStatus === 'simulation' ? 'Simulation : ' : ''}${pressureCorrection > 0 ? '+' : ''}${(pressureCorrection * 100).toFixed(0)} cm`
          : 'Pas de correction',
      color: 'text-accent-teal',
      icon: <Gauge className="w-5 h-5 text-text-muted" />,
      hasToggle: true,
    },
    {
      label: 'PROCHAIN',
      value: nextLabel.text,
      sub: tideData.nextEvent ? fmtTime(tideData.nextEvent.time) : '—',
      color: nextLabel.color,
      icon: <Clock className="w-5 h-5 text-text-muted" />,
    },
  ];

  return (
    <motion.div
      custom={2}
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      className="gradient-surface rounded-2xl border border-[rgba(78,205,196,0.06)] p-6 shadow-[0_4px_24px_rgba(0,0,0,0.2)]"
    >
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {metrics.map((m, i) => (
          <motion.div
            key={m.label}
            custom={i}
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{
              delay: 0.2 + i * 0.06,
              duration: 0.35,
              ease: easeSmooth,
            }}
            className="flex flex-col"
          >
            <div className="flex items-center gap-1.5 mb-2">
              {m.icon}
              <span className="font-mono-label text-text-muted">{m.label}</span>
              {'hasToggle' in m && m.hasToggle && (
                <button
                  onClick={onTogglePressure}
                  role="switch"
                  aria-checked={pressureEnabled}
                  aria-label="Correction barométrique (indicateur)"
                  className={`ml-auto relative w-8 h-4 rounded-full transition-colors duration-200 ${
                    pressureEnabled ? 'bg-accent-teal' : 'bg-bg-surface'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform duration-200 ${
                      pressureEnabled ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              )}
            </div>
            <span className={`font-data-medium ${m.color}`}>{m.value}</span>
            <span className="text-[0.8125rem] text-text-muted mt-0.5">
              {m.sub}
            </span>
          </motion.div>
        ))}
      </div>
    </motion.div>
  );
}

// ============================================================
// Section 4b: Timeline
// ============================================================

interface TimelineProps {
  events: TideEvent[];
  reversals: TideReversal[];
  windows: TideWindow[];
}

interface TimelineItem {
  time: Date;
  label: string;
  detail: string;
  color: string;
  icon: 'BM' | 'PM' | 'endEbb' | 'endFlood' | 'open' | 'close';
}

function Timeline({ events, reversals, windows }: TimelineProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(interval);
  }, []);

  const items = useMemo<TimelineItem[]>(() => {
    const result: TimelineItem[] = [];

    for (const e of events) {
      if (e.type === 'BM') {
        result.push({
          time: e.time,
          label: `BM ${fmtTime(e.time)}`,
          detail: `Basse mer · ${e.height.toFixed(2)} m`,
          color: '#2196F3',
          icon: 'BM',
        });
      } else {
        result.push({
          time: e.time,
          label: `PM ${fmtTime(e.time)}`,
          detail: `Pleine mer · ${e.height.toFixed(2)} m`,
          color: '#4ECDC4',
          icon: 'PM',
        });
      }
    }

    for (const reversal of reversals) {
      const isEndEbb = reversal.type === 'fin_jusant';
      result.push({
        time: reversal.time,
        label: `${isEndEbb ? 'Début du flot' : 'Début du jusant'} ${fmtTime(reversal.time)}`,
        detail: isEndEbb ? '5 h avant la PM' : '1 h 30 après la PM',
        color: isEndEbb ? '#2196F3' : '#4ECDC4',
        icon: isEndEbb ? 'endEbb' : 'endFlood',
      });
    }

    for (const w of windows) {
      result.push({
        time: w.openTime,
        label: `Ouverture ${fmtTime(w.openTime)}`,
        detail: 'Seuil 7.30m atteint',
        color: '#2ECC71',
        icon: 'open',
      });
      result.push({
        time: w.closeTime,
        label: `Fermeture ${fmtTime(w.closeTime)}`,
        detail: `${w.durationMinutes.toFixed(0)} min de plage`,
        color: '#E74C3C',
        icon: 'close',
      });
    }

    result.sort((a, b) => a.time.getTime() - b.time.getTime());
    return result;
  }, [events, reversals, windows]);

  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  const dayStartMs = dayStart.getTime();
  const dayEndMs = dayEnd.getTime();

  // Position proportionnelle dans la journée (0-100%), avec gestion correcte
  // des plages qui commencent la veille ou se terminent le lendemain.
  const getPosition = (time: Date): number => {
    const raw = ((time.getTime() - dayStartMs) / (dayEndMs - dayStartMs)) * 100;
    return Math.min(100, Math.max(0, raw));
  };

  const TIER_STEP_PX = 22;
  const LABEL_HEIGHT_PX = 18;
  const LABEL_BASE_BOTTOM_PX = 18;

  // Répartit les étiquettes sur le nombre d'étages nécessaire pour éviter tout
  // chevauchement dès 640 px (largeur minimale où les étiquettes sont visibles).
  // Avec `left: pos%` et `translateX(-pos%)`, l'écart entre deux étiquettes
  // triées par heure croît avec la largeur de la frise : sans chevauchement
  // sur la frise la plus étroite, aucun chevauchement non plus sur écran large.
  const { positionedItems, tierCount } = (() => {
    // À 640 px de viewport : main px-6 (48) + carte p-6 (48) + bordure (2) = 98 px,
    // soit 542 px sans ascenseur vertical (~525 px avec ascenseur classique).
    const MIN_TIMELINE_WIDTH_PX = 520;
    const CHAR_WIDTH_PX = 6.2; // JetBrains Mono / monospace à 10 px (~6 px/caractère + marge)
    const LABEL_EXTRA_PX = 16; // px-1.5 (12 px) + 4 px de sécurité
    const MIN_LABEL_GAP_PX = 6; // écart minimal entre deux étiquettes d'un même étage

    const lastRightByTier: number[] = [];
    const positioned = items
      .filter(
        (item) =>
          item.time.getTime() >= dayStartMs && item.time.getTime() < dayEndMs
      )
      .map((item) => {
        const pos = getPosition(item.time);
        const fraction = pos / 100;
        const labelWidth = item.label.length * CHAR_WIDTH_PX + LABEL_EXTRA_PX;
        const left = fraction * (MIN_TIMELINE_WIDTH_PX - labelWidth);
        const right = left + labelWidth;

        let tier = 0;
        while (
          lastRightByTier[tier] !== undefined &&
          left < lastRightByTier[tier] + MIN_LABEL_GAP_PX
        ) {
          tier++;
        }
        lastRightByTier[tier] = right;
        return { ...item, pos, tier };
      });

    return { positionedItems: positioned, tierCount: lastRightByTier.length };
  })();

  // Marge haute au-dessus de la barre (h-2 = 8 px) à partir de 640 px :
  // sommet de l'étage le plus haut + 16 px d'air sous le titre. Sous 640 px, `mt-6` ne change pas.
  const BAR_HEIGHT_PX = 8;
  const TITLE_CLEARANCE_PX = 16;
  const desktopTopMarginPx =
    tierCount > 0
      ? LABEL_BASE_BOTTOM_PX +
        (tierCount - 1) * TIER_STEP_PX +
        LABEL_HEIGHT_PX -
        BAR_HEIGHT_PX +
        TITLE_CLEARANCE_PX
      : 24;

  const nowPosition = getPosition(now);

  return (
    <motion.div
      custom={4}
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      className="gradient-surface rounded-2xl border border-[rgba(78,205,196,0.06)] p-6 shadow-[0_4px_24px_rgba(0,0,0,0.2)]"
    >
      <h3 className="font-outfit font-semibold text-xl text-text-primary mb-1">
        Chronologie de la journée
      </h3>

      {/* Timeline bar */}
      <div
        className="relative mb-14 mt-6 sm:mt-[var(--timeline-mt)]"
        style={{ '--timeline-mt': `${desktopTopMarginPx}px` } as CSSProperties}
      >
        {/* Barre de fond */}
        <div className="h-2 bg-bg-surface rounded-full w-full relative">
          {/* Plages d'ouverture */}
          {windows.map((w, i) => {
            const visibleStart = new Date(
              Math.max(w.openTime.getTime(), dayStartMs)
            );
            const visibleEnd = new Date(
              Math.min(w.closeTime.getTime(), dayEndMs)
            );
            if (visibleEnd.getTime() <= visibleStart.getTime()) return null;

            const start = getPosition(visibleStart);
            const end = getPosition(visibleEnd);
            return (
              <div
                key={i}
                className="absolute h-full rounded-full bg-[rgba(46,204,113,0.3)]"
                style={{
                  left: `${start}%`,
                  width: `${end - start}%`,
                }}
              />
            );
          })}
        </div>

        {/* Points d'événements + étiquettes étagées */}
        {positionedItems.map((item, i) => (
          <motion.div
            key={i}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.5 + i * 0.08, duration: 0.3 }}
          >
            {/* Trait de rappel vers l'étiquette */}
            <div
              className="hidden sm:block absolute -translate-x-1/2 w-px"
              style={{
                left: `${item.pos}%`,
                bottom: '12px',
                height: `${6 + item.tier * TIER_STEP_PX}px`,
                backgroundColor: `${item.color}50`,
              }}
            />
            {/* Étiquette */}
            <div
              className="hidden sm:block absolute z-10 whitespace-nowrap"
              style={{
                left: `${item.pos}%`,
                bottom: `${LABEL_BASE_BOTTOM_PX + item.tier * TIER_STEP_PX}px`,
                transform: `translateX(-${item.pos}%)`,
              }}
            >
              <span
                className="block font-mono text-[10px] leading-[14px] px-1.5 py-0.5 rounded"
                style={{
                  color: item.color,
                  backgroundColor: `${item.color}15`,
                }}
              >
                {item.label}
              </span>
            </div>
            {/* Point sur la barre */}
            <div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full border-2 border-bg-primary"
              style={{
                left: `${item.pos}%`,
                backgroundColor: item.color,
              }}
            />
          </motion.div>
        ))}

        {/* Repère explicite de l'heure actuelle */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.8, duration: 0.3 }}
          className="absolute top-1/2 z-20 -translate-y-1/2 -translate-x-1/2 pointer-events-none"
          style={{ left: `${nowPosition}%` }}
        >
          <div className="absolute left-1/2 top-1/2 h-7 w-px -translate-x-1/2 -translate-y-1/2 bg-sun-gold/80" />
          <div className="relative w-3 h-3 rounded-full border-2 border-bg-primary bg-sun-gold shadow-[0_0_10px_rgba(255,193,7,0.45)]" />
          <div
            className="absolute left-1/2 top-5 whitespace-nowrap rounded-md border border-sun-gold/30 bg-bg-secondary px-2 py-1 shadow-lg"
            style={{ transform: `translateX(-${nowPosition}%)` }}
          >
            <div className="flex items-center gap-1.5 text-sun-gold">
              <Clock className="h-3 w-3" />
              <span className="font-mono text-[10px] font-medium">
                Maintenant {fmtTime(now)}
              </span>
            </div>
          </div>
        </motion.div>
      </div>

      {/* Échelle horaire */}
      <div className="relative h-4 mb-4">
        {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
          <div
            key={h}
            className="absolute -translate-x-1/2"
            style={{ left: `${(h / 24) * 100}%` }}
          >
            <span className="font-mono text-[10px] text-text-muted">
              {String(h).padStart(2, '0')}h
            </span>
          </div>
        ))}
      </div>

      {/* Tableau récapitulatif */}
      <div className="mt-6 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[rgba(78,205,196,0.06)]">
              <th className="text-left py-2 px-3 font-mono-label text-text-muted">
                Événement
              </th>
              <th className="text-left py-2 px-3 font-mono-label text-text-muted">
                Heure
              </th>
              <th className="text-left py-2 px-3 font-mono-label text-text-muted">
                Hauteur
              </th>
              <th className="text-left py-2 px-3 font-mono-label text-text-muted">
                Note
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, i) => {
              const isTide = item.icon === 'PM' || item.icon === 'BM';
              const isOpening = item.icon === 'open';
              const rowClass = isOpening
                ? 'bg-[rgba(46,204,113,0.04)]'
                : item.icon === 'close'
                  ? 'bg-[rgba(231,76,60,0.04)]'
                  : i % 2 === 0
                    ? 'bg-bg-primary/30'
                    : 'bg-bg-secondary/30';

              return (
                <tr
                  key={`${item.icon}-${item.time.getTime()}`}
                  className={`border-b border-[rgba(78,205,196,0.04)] ${rowClass}`}
                >
                  <td
                    className={`py-2.5 px-3 ${
                      isOpening
                        ? 'border-l-[3px] border-status-open'
                        : item.icon === 'close'
                          ? 'border-l-[3px] border-status-closed'
                          : ''
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      {item.icon === 'PM' && (
                        <ArrowUp className="w-3.5 h-3.5 text-accent-teal" />
                      )}
                      {item.icon === 'BM' && (
                        <ArrowDown className="w-3.5 h-3.5 text-accent-ocean" />
                      )}
                      {item.icon === 'endEbb' && (
                        <Waves className="w-3.5 h-3.5 text-accent-ocean" />
                      )}
                      {item.icon === 'endFlood' && (
                        <Waves className="w-3.5 h-3.5 text-accent-teal" />
                      )}
                      {isOpening && (
                        <Unlock className="w-3.5 h-3.5 text-status-open" />
                      )}
                      {item.icon === 'close' && (
                        <Lock className="w-3.5 h-3.5 text-status-closed" />
                      )}
                      <span
                        className={`font-medium ${
                          isOpening
                            ? 'text-status-open'
                            : item.icon === 'close'
                              ? 'text-status-closed'
                              : 'text-text-primary'
                        }`}
                      >
                        {item.icon === 'PM'
                          ? 'Pleine Mer'
                          : item.icon === 'BM'
                            ? 'Basse Mer'
                            : item.icon === 'endEbb'
                              ? 'Début du flot'
                              : item.icon === 'endFlood'
                                ? 'Début du jusant'
                                : isOpening
                                  ? 'Ouverture'
                                  : 'Fermeture'}
                      </span>
                    </div>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-text-primary">
                    {fmtTime(item.time)}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-accent-teal">
                    {isTide ? item.detail : isOpening ? '7.30 m' : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-text-muted">
                    {isTide ? '—' : item.detail}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </motion.div>
  );
}

// ============================================================
// Section: Pression barométrique
// ============================================================

interface PressureSectionProps {
  pressure: number;
  predictedPressure: number | null;
  isSimulation: boolean;
  canSimulate: boolean;
  enabled: boolean;
  onToggle: () => void;
  onPressureChange: (p: number) => void;
  onResetToAuto: () => void;
  correction: number;
}

function PressureSection({
  pressure,
  predictedPressure,
  isSimulation,
  canSimulate,
  enabled,
  onToggle,
  onPressureChange,
  onResetToAuto,
  correction,
}: PressureSectionProps) {
  return (
    <motion.div
      custom={5}
      variants={cardVariants}
      initial="hidden"
      animate="visible"
      className="gradient-surface rounded-2xl border border-[rgba(78,205,196,0.06)] p-6 shadow-[0_4px_24px_rgba(0,0,0,0.2)]"
    >
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Gauge className="w-5 h-5 text-text-muted" />
          <h3 className="font-outfit font-semibold text-lg text-text-primary">
            Correction barométrique
          </h3>
        </div>
        <button
          onClick={onToggle}
          role="switch"
          aria-checked={enabled}
          aria-label="Correction barométrique"
          className={`relative w-10 h-5 rounded-full transition-colors duration-200 ${
            enabled ? 'bg-accent-teal' : 'bg-bg-surface'
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform duration-200 ${
              enabled ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {/* Prévision météo, distincte de la simulation manuelle. */}
      <div className="flex items-center justify-between mb-3 text-[0.8125rem]">
        <span className="text-text-secondary">
          Pression prévue à Perros actuellement
        </span>
        <span className="font-mono text-text-accent">{predictedPressure === null ? 'Indisponible' : `${predictedPressure} hPa`}</span>
      </div>

      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
        <div className="flex-1 w-full">
          <div className="flex items-center justify-between mb-2">
            <span className="font-mono-label text-text-muted">
              {isSimulation ? 'Simulation à pression constante' : 'Simulation manuelle (curseur)'}
            </span>
            <span className="font-mono text-sm text-text-accent">
              {pressure} hPa
            </span>
          </div>
          <input
            type="range"
            min={970}
            max={1040}
            step={0.1}
            value={pressure}
            onChange={(e) => onPressureChange(Number(e.target.value))}
            disabled={!enabled || !canSimulate}
            aria-label="Pression de simulation"
            className="w-full h-1.5 bg-bg-surface rounded-full appearance-none cursor-pointer accent-accent-teal disabled:opacity-50"
          />
          <div className="flex justify-between mt-1">
            <span className="font-mono text-[10px] text-text-muted">970</span>
            {enabled && isSimulation && (
              <button
                onClick={onResetToAuto}
                className="flex items-center gap-1 text-[10px] text-accent-teal hover:brightness-110 transition-all"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                Revenir au suivi automatique
              </button>
            )}
            <span className="font-mono text-[10px] text-text-muted">1040</span>
          </div>
        </div>

        <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-bg-primary/50">
          <span className="font-mono-label text-text-muted">Correction actuelle</span>
          <span
            className={`font-mono text-sm font-medium ${
              correction <= 0 ? 'text-status-open' : 'text-status-warning'
            }`}
          >
            {correction > 0 ? '+' : ''}
            {(correction * 100).toFixed(0)} cm
          </span>
          {!enabled && (
            <span className="text-[10px] text-text-muted ml-1">(désactivé)</span>
          )}
        </div>
      </div>

      <p className="mt-3 text-[0.8125rem] text-text-muted flex items-start gap-1.5">
        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
        {!canSimulate ? 'Les réglages de correction et de simulation s’appliquent aux prédictions SHOM. Voir la provenance des données ci-dessus.'
          : !enabled ? 'Désactivée : aucune correction n’est appliquée aux prédictions SHOM.'
          : isSimulation ? 'Simulation : la pression choisie est appliquée à toutes les heures. Revenir au suivi automatique pour retrouver la météo prévue.'
          : 'Suivi automatique : chaque hauteur est corrigée avec la pression prévue à son horaire, y compris les prochains jours. Déplacer le curseur active une simulation à pression constante.'}
      </p>
    </motion.div>
  );
}

// ============================================================
// Page principale
// ============================================================

export default function Home() {
  const [tideData, setTideData] = useState<TideData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pressureEnabled, setPressureEnabled] = useState(true);
  const [manualPressure, setManualPressure] = useState<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  // Ignore les réponses d'un ancien réglage lorsque l'utilisateur bascule vite.
  const requestId = useRef({ id: 0 });

  const loadData = useCallback(async () => {
    const id = ++requestId.current.id;
    setIsLoading(true);
    setError(null);
    try {
      const correction = !pressureEnabled ? 0
        : manualPressure === null ? 'auto' : getPressureCorrection(manualPressure);
      // La carte principale doit connaître la prochaine ouverture même pendant
      // plusieurs jours de morte-eau. SHOM publie actuellement jusqu'à J+10 ;
      // les prévisions détaillées restent volontairement à 7 jours.
      const data = await getTideDataForDate(new Date(), correction, 10);
      if (id !== requestId.current.id) return;
      setTideData(data);
      setLastUpdated(new Date());
    } catch {
      if (id === requestId.current.id) setError('Impossible de récupérer les données marégraphiques.');
    } finally {
      if (id === requestId.current.id) setIsLoading(false);
    }
  }, [pressureEnabled, manualPressure]);

  useEffect(() => {
    const request = requestId.current;
    loadData();
    return () => { request.id++; };
  }, [loadData]);

  // Auto-refresh toutes les 5 minutes
  useEffect(() => {
    const iv = setInterval(loadData, 5 * 60 * 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') loadData(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadData]);

  if (isLoading && !tideData) {
    return (
      <Layout lastUpdated={lastUpdated}>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-center">
            <Waves className="w-8 h-8 text-accent-teal animate-pulse mx-auto mb-3" />
            <p className="text-text-secondary">Chargement des données...</p>
          </div>
        </div>
      </Layout>
    );
  }

  if (error && !tideData) {
    return (
      <Layout lastUpdated={lastUpdated}>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-center bg-[rgba(231,76,60,0.1)] border border-[rgba(231,76,60,0.2)] rounded-2xl p-6 max-w-md">
            <AlertTriangle className="w-8 h-8 text-status-closed mx-auto mb-3" />
            <p className="text-text-primary mb-4">{error}</p>
            <button
              onClick={loadData}
              className="px-4 py-2 bg-accent-teal text-bg-primary font-outfit font-semibold rounded-lg hover:brightness-110 transition-all"
            >
              Réessayer
            </button>
          </div>
        </div>
      </Layout>
    );
  }

  if (!tideData) return null;

  return (
    <Layout lastUpdated={lastUpdated}>
      {/* Titre de page */}
      <div className="mb-6">
        <h1 className="font-outfit font-bold text-[2.5rem] text-text-primary tracking-tight leading-tight">
          Prévisions horaires du seuil basculant
        </h1>
        <p className="text-text-secondary text-[0.9375rem] mt-1 capitalize">
          {fmtDate(new Date())}
        </p>
        <p className="text-[0.8125rem] text-text-muted mt-1">
          {tideData.source === 'shom'
            ? 'Source : prédictions officielles SHOM (Perros-Guirec)'
            : tideData.source === 'openmeteo'
              ? 'Source : Open-Meteo — SHOM indisponible'
              : 'Source : données de démonstration — aucune API accessible'}
        </p>
      </div>

      {/* Avertissement données dégradées */}
      {tideData.source !== 'shom' && (
        <div className="mb-6 flex items-start gap-2.5 bg-status-warning/10 border border-status-warning/25 rounded-xl px-4 py-3">
          <AlertTriangle className="w-4 h-4 text-status-warning mt-0.5 flex-shrink-0" />
          <p className="text-[0.875rem] text-text-secondary">
            {tideData.source === 'openmeteo'
              ? 'Estimation, écart possible de 10 min ou plus. Appelez la capitainerie avant de sortir.'
              : 'Aucune source de données accessible — les horaires affichés sont fictifs. Ne pas utiliser pour naviguer.'}
          </p>
        </div>
      )}

      <div className="mb-6"><PressureNotice data={tideData} /></div>

      {tideData.dayIncomplete && (
        <p className="mb-6 rounded-xl border border-status-warning/25 bg-status-warning/10 px-4 py-3 text-status-warning">
          Données de marée incomplètes aujourd'hui
        </p>
      )}

      {/* Layout grille */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Colonne gauche */}
        <div className="flex flex-col gap-6">
          <StatusCard
            tideData={tideData}
            onRefresh={loadData}
            isLoading={isLoading}
          />
          <MetricsRow
            tideData={tideData}
            pressureEnabled={pressureEnabled}
            onTogglePressure={() => setPressureEnabled((v) => !v)}
          />
          <PressureSection
            pressure={manualPressure ?? tideData.pressure ?? 1013.25}
            predictedPressure={tideData.pressure}
            isSimulation={manualPressure !== null}
            canSimulate={tideData.source === 'shom'}
            enabled={pressureEnabled}
            onToggle={() => setPressureEnabled((v) => !v)}
            onPressureChange={setManualPressure}
            onResetToAuto={() => setManualPressure(null)}
            correction={tideData.pressureCorrection}
          />
        </div>

        {/* Colonne droite */}
        <div className="flex flex-col gap-6">
          <TideChart
            events={tideData.events}
            windows={tideData.windows}
            coefficient={tideData.coefficient}
            stateUncertain={tideData.stateUncertain}
            currentHeight={tideData.currentHeight}
            curve={tideData.curve}
          />
        </div>
      </div>

      {/* Règles de bascule de la porte */}
      <div className="mt-6">
        <div className="gradient-surface rounded-2xl border border-[rgba(78,205,196,0.06)] p-6 shadow-[0_4px_24px_rgba(0,0,0,0.2)]">
          <h3 className="font-outfit font-semibold text-xl text-text-primary mb-1">
            Conditions de déclenchement du seuil
          </h3>
          <p className="text-[0.9375rem] text-text-secondary mb-4">
            L’automate ouvre et ferme la porte selon la hauteur d’eau. Voici les
            règles de bascule qui produisent les horaires présentés.
          </p>

          <div className="flex items-start gap-2.5 mb-3">
            <Unlock className="w-4 h-4 text-status-open mt-0.5 flex-shrink-0" />
            <p className="text-[0.9375rem] text-text-secondary">
              <span className="text-text-primary font-medium">Ouverture</span> :
              quand la marée montante franchit{' '}
              <span className="font-mono text-text-accent">7,30 m</span>.
            </p>
          </div>

          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-status-closed mt-0.5 flex-shrink-0" />
            <div className="text-[0.9375rem] text-text-secondary">
              <span className="text-text-primary font-medium">Fermeture</span>,
              selon la pleine mer (PM) et le coefficient :
              <ul className="mt-1.5 space-y-1 list-disc list-inside marker:text-text-muted">
                <li>
                  <span className="text-text-primary font-medium">PM ≤ 7,60 m</span> →
                  fermeture <span className="font-mono text-text-accent">à la pleine mer</span> ;
                </li>
                <li>
                  <span className="text-text-primary font-medium">PM &gt; 7,60 m et coef &lt; 70</span> →
                  fermeture sur la descente à{' '}
                  <span className="font-mono text-text-accent">7,60 m</span> ;
                </li>
                <li>
                  <span className="text-text-primary font-medium">PM &gt; 7,60 m et coef ≥ 70</span> →
                  fermeture sur la descente à{' '}
                  <span className="font-mono text-text-accent">8,00 m</span>.
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Timeline - pleine largeur */}
      <div className="mt-6">
        <Timeline
          events={tideData.events}
          reversals={tideData.reversals}
          windows={tideData.windows}
        />
      </div>
    </Layout>
  );
}
