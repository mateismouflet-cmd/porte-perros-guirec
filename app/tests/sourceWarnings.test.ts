import assert from 'node:assert/strict';
import test from 'node:test';
import { getSourceWarnings } from '../src/lib/sourceWarnings.ts';
import type { TideSource } from '../src/lib/tideEngine.ts';

test('Prévisions signale uniquement les jours estimés ou fictifs après un premier jour SHOM', () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: new Date(2026, 11, 29 + i),
    source: 'shom' as TideSource,
  }));
  assert.deepEqual(getSourceWarnings(days), []);

  days[3].source = 'openmeteo';
  days[6].source = 'openmeteo';
  const estimates = getSourceWarnings(days);
  assert.equal(estimates.length, 1);
  assert.match(estimates[0], /Open-Meteo \(vendredi 1er janvier, lundi 4 janvier\)\./);
  assert.match(estimates[0], /10 min ou plus.*Appelez la capitainerie/);
  assert.doesNotMatch(estimates[0], /déc\.|[23] janv/);

  days[5].source = 'mock';
  const mixed = getSourceWarnings(days);
  assert.equal(mixed.length, 2);
  assert.match(mixed[0], /fictives.*dimanche 3 janvier.*Ne pas utiliser pour naviguer/);
  assert.equal(mixed[1], estimates[0]);
});

test('Le bandeau écrit « 1er » pour le premier jour de chaque mois sans changer les autres dates', () => {
  const days = [
    { date: new Date(2027, 0, 31), source: 'openmeteo' as TideSource },
    { date: new Date(2027, 1, 1), source: 'openmeteo' as TideSource },
    { date: new Date(2027, 1, 2), source: 'openmeteo' as TideSource },
    { date: new Date(2027, 4, 1), source: 'mock' as TideSource },
  ];
  const warnings = getSourceWarnings(days);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /fictives de démonstration \(samedi 1er mai\)\./);
  assert.match(warnings[1], /Open-Meteo \(dimanche 31 janvier, lundi 1er février, mardi 2 février\)\./);
});
