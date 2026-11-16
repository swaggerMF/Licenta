import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreEpisode, rankSuggestions } from './classifier-model.js';

// Same layout as classifier.py: z = [1, standardized features..., missing indicators...].
const sub = (labels, weights, constants = labels.map(() => null)) => ({
  labels, preprocessing: { median: [100], mean: [100], scale: [10] }, weights, constants });
const model = {
  version: 2, features: ['min_glucose'], labels: ['DEEP', 'LONG', 'RARE'], thresholds: { DEEP: 0.3, LONG: 0.5, RARE: 0.5 },
  submodels: { HYPO: sub(['DEEP'], [[0], [-2], [0]]), HYPER: sub(['LONG'], [[1], [0], [0]]) },
};

test('routes by episode type and leaves other labels at zero', () => {
  const hypo = scoreEpisode(model, { episode_type: 'HYPO', min_glucose: 90 });
  assert.equal(hypo.LONG, 0); assert.equal(hypo.RARE, 0);
  assert.ok(Math.abs(hypo.DEEP - 1 / (1 + Math.exp(-2))) < 1e-12);
  // Missing values use the training median and set the missing indicator.
  assert.equal(scoreEpisode(model, { episode_type: 'HYPO', min_glucose: null }).DEEP, 0.5);
  assert.deepEqual(scoreEpisode(model, { episode_type: 'UNKNOWN' }), { DEEP: 0, LONG: 0, RARE: 0 });
});

test('suggestions use per-label thresholds and omit unmodeled labels', () => {
  const rows = rankSuggestions(model, { episode_type: 'HYPER', min_glucose: 150 });
  assert.deepEqual(rows.map(r => [r.label, r.suggested]), [['LONG', true]]);
  const low = rankSuggestions({ ...model, thresholds: { ...model.thresholds, LONG: 0.9 } }, { episode_type: 'HYPER', min_glucose: 150 });
  assert.deepEqual(low.map(r => [r.label, r.suggested]), [['LONG', false]]);
});

test('version 1 models keep the global threshold', () => {
  const v1 = { version: 1, features: ['min_glucose'], labels: ['A', 'B'], threshold: 0.5, ...sub(['A', 'B'], [[0, 0], [1, -1], [0, 0]]) };
  const rows = rankSuggestions(v1, { min_glucose: 120 });
  assert.deepEqual(rows.map(r => [r.label, r.suggested]), [['A', true], ['B', false]]);
});

test('mutually exclusive labels propose only the strongest one', () => {
  const pair = { version: 2, features: ['min_glucose'], labels: ['PERSISTENT_POST_MEAL_HYPER', 'TRANSIENT_POST_MEAL_HYPER'],
    thresholds: { PERSISTENT_POST_MEAL_HYPER: 0.1, TRANSIENT_POST_MEAL_HYPER: 0.1 },
    submodels: { HYPER: sub(['PERSISTENT_POST_MEAL_HYPER', 'TRANSIENT_POST_MEAL_HYPER'], [[1, -1], [0, 0], [0, 0]]) } };
  const rows = rankSuggestions(pair, { episode_type: 'HYPER', min_glucose: 100 });
  assert.deepEqual(rows.map(r => [r.label, r.suggested]), [['PERSISTENT_POST_MEAL_HYPER', true], ['TRANSIENT_POST_MEAL_HYPER', false]]);
});
