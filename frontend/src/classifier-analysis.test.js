import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeComparison, contextTreatments } from './classifier-analysis.js';

test('multi-label review distinguishes missed, extra and correctly absent labels at the model threshold', () => {
  const result = episodeComparison({ actual: ['A', 'B'], probabilities: { A: .5, B: .49, C: .9, D: .1 } }, ['A', 'B', 'C', 'D']);
  assert.deepEqual(result.missed.map(r => r.label), ['B']);
  assert.deepEqual(result.extra.map(r => r.label), ['C']);
  assert.deepEqual(result.correct.map(r => r.label), ['A']);
  assert.equal(result.rows[3].outcome, 'absent');
});

test('context markers preserve overnight timestamps, raw carb units and basal rates without duplicating boluses', () => {
  const treatments = contextTreatments({ window: { start_at: '2000-01-01T23:00:00', end_at: '2000-01-02T02:00:00' }, observations: [
    { id: 'carbs', kind: 'recorded_carbs_raw', at: '2000-01-01T23:55:00', value: 30 },
    { id: 'bolus', kind: 'recorded_bolus_components', at: '2000-01-02T00:05:00', value: 3, source_record: { type: 'Dual' } },
    { id: 'normalized', kind: 'delivered_bolus', at: '2000-01-02T00:05:00', value: 2 },
    { id: 'basal', kind: 'basal_rate', at: '2000-01-02T00:15:00', value: .5 },
    { id: 'outside', kind: 'recorded_carbs', at: '2000-01-02T03:00:00', value: 10 },
  ] });
  assert.deepEqual(treatments.map(t => [t.kind, t.minute]), [['meal', 55], ['insulin', 65], ['basal', 75]]);
  assert.equal(treatments[0].tooltipValue, '30 (CarbInput brut)');
  assert.match(treatments[1].tooltipDescription, /nu indică livrarea instantanee/);
  assert.equal(treatments[2].tooltipValue, '0,5 U/oră');
});

test('normalized treatments retain grams and unknown quantities stay unknown', () => {
  const treatments = contextTreatments({ window: { start_at: '2000-01-01T00:00:00', end_at: '2000-01-01T02:00:00' }, observations: [
    { kind: 'recorded_carbs', at: '2000-01-01T01:00:00', value: 20 },
    { kind: 'delivered_bolus', at: '2000-01-01T01:01:00', value: null },
  ] });
  assert.equal(treatments[0].tooltipValue, '20 g glucide');
  assert.equal(treatments[1].tooltipValue, 'Cantitate necunoscută');
});
