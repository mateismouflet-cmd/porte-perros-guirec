import { format } from 'date-fns';
import { fr } from 'date-fns/locale';
import type { TideSource } from './tideEngine';

function formatWarningDate(date: Date): string {
  const day = date.getDate() === 1 ? "'1er'" : 'd';
  return format(date, `EEEE ${day} MMMM`, { locale: fr });
}

export function getSourceWarnings(days: { date: Date; source: TideSource }[]): string[] {
  const estimates: string[] = [];
  const examples: string[] = [];
  for (const { date, source } of days) {
    if (source === 'shom') continue;
    const dates = source === 'mock' ? examples : estimates;
    dates.push(formatWarningDate(date));
  }

  const warnings: string[] = [];
  if (examples.length) {
    warnings.push(`Aucune source accessible. Données fictives de démonstration (${examples.join(', ')}). Ne pas utiliser pour naviguer.`);
  }
  if (estimates.length) {
    warnings.push(`SHOM indisponible. Estimations Open-Meteo (${estimates.join(', ')}). Écart possible de 10 min ou plus. Appelez la capitainerie avant de sortir.`);
  }
  return warnings;
}
