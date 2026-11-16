import test from 'node:test';
import assert from 'node:assert/strict';
import { preBolusFeatures, bolusCurveFeatures } from './classifier-features.mjs';

const time = minutes => new Date(Date.UTC(2000, 0, 1, 12, minutes)).toISOString().slice(0, 19);
function sample() {
  return { context: { event: { start_at: time(30), end_at: time(120) }, observations: [
    ...Array.from({ length: 13 }, (_, i) => ({ kind: 'cgm', at: time(-60 + i * 5), value: 100 + i * 5 })),
    { kind: 'delivered_bolus', at: time(0), value: 2 },
  ] } };
}
test('pre-bolus descriptors capture known rise and ignore later readings and written labels', () => {
  const doc = sample();
  const result = preBolusFeatures(doc);
  assert.equal(result.pre_bolus_delta_30m, 30);
  assert.equal(result.pre_bolus_delta_60m, 60);
  assert.equal(result.pre_bolus_slope_30m, 1);
  assert.equal(result.pre_bolus_rising_fraction_60m, 1);
  assert.equal(result.glucose_before_bolus, 160);
  assert.equal(result.bolus_anchor_offset_minutes, -30);
  doc.context.observations.push({ kind: 'cgm', at: time(5), value: 500 });
  doc.annotations = [{ label: 'BOLUS_AFTER_MEAL' }];
  doc.user_explanation = { text: 'meal at 11:00' };
  assert.deepEqual(preBolusFeatures(doc), result);
});

test('post-bolus rise and sustained return are descriptors, with truncated follow-up remaining unknown', () => {
  const doc = sample();
  for (let t = 5; t <= 240; t += 5) doc.context.observations.push({ kind: 'cgm', at: time(t),
    value: t <= 60 ? 160 + t : t <= 120 ? 220 - (t - 60) : 160 });
  const result = bolusCurveFeatures(doc);
  assert.equal(result.post_bolus_peak_rise_120m, 60);
  assert.equal(result.post_bolus_time_to_peak_120m, 60);
  assert.equal(result.post_bolus_return_within_30_240m, 1);
  assert.equal(result.post_bolus_time_to_return_240m, 90);
  assert.equal(result.post_bolus_end_delta_240m, 0);
  assert.equal(result.post_bolus_hypo_observed_240m, 0);
  assert.equal(result.post_bolus_additional_bolus_count_240m, null);
  doc.context.observations = doc.context.observations.filter(o => o.at <= time(120));
  doc.context.observations.filter(o => o.at > time(60)).forEach(o => { o.value = 220; });
  assert.equal(bolusCurveFeatures(doc).post_bolus_return_within_30_240m, null);
});

test('isolated return sample does not establish sustained recovery and later low is recorded', () => {
  const doc = sample();
  for (let t = 5; t <= 240; t += 5) doc.context.observations.push({ kind: 'cgm', at: time(t),
    value: t === 150 ? 160 : t === 200 ? 60 : 230 });
  const result = bolusCurveFeatures(doc);
  assert.equal(result.post_bolus_return_within_30_240m, 0);
  assert.equal(result.post_bolus_hypo_observed_240m, 1);
});
test('missing bolus, extended-only boluses and incomplete CGM never fabricate trends', () => {
  const doc = sample();
  doc.context.observations = doc.context.observations.filter(o => o.kind !== 'delivered_bolus');
  doc.context.observations.push({ kind: 'recorded_bolus_components', at: time(0), value: 2 });
  assert.ok(Object.values(preBolusFeatures(doc)).every(v => v === null));
  doc.context.observations.push({ kind: 'delivered_bolus', at: time(0), value: 2 });
  doc.context.observations = doc.context.observations.filter(o => ![time(-15), time(-10)].includes(o.at));
  const result = preBolusFeatures(doc);
  assert.equal(result.pre_bolus_slope_30m, null);
  assert.equal(result.pre_bolus_delta_60m, null);
  assert.ok(result.pre_bolus_coverage_30m < 1);
});
test('anchor selection is deterministic and ignores distant boluses and conflicting CGM', () => {
  const doc = sample();
  doc.context.observations.push({ kind: 'delivered_bolus', at: time(-180), value: 10 });
  doc.context.observations.push({ kind: 'cgm', at: time(0), value: 200 });
  const result = preBolusFeatures(doc);
  assert.equal(result.bolus_anchor_units, 2);
  assert.equal(result.glucose_before_bolus, null);
  assert.equal(result.pre_bolus_delta_30m, null);
});
