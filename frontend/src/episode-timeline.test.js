import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeTimeline, timelineFacts, timelineText, turningPoints, glucoseZone } from './episode-timeline.js';
import { LABEL_GLOSSARY, glossaryText } from './label-glossary.js';
import { ANNOTATION_TAXONOMY } from './annotation-schema.js';

const stamp = min => new Date(Date.UTC(2000, 0, 1, 12, 0) + min * 60000).toISOString().slice(0, 19);
const cgm = (min, value) => ({ id: `cgm:${min}`, kind: 'cgm', at: stamp(min), value, unit: 'mg/dL' });
// Flat at 110, bolus at -40, rise to 260 by +60, fall to 100 by +200.
function context(extra = [], values = null) {
  const series = values ?? Array.from({ length: 73 }, (_, i) => {
    const min = -160 + i * 5;
    const value = min <= -20 ? 110 : min <= 60 ? 110 + (min + 20) * 150 / 80 : Math.max(100, 260 - (min - 60) * 160 / 140);
    return [min, Math.round(value)];
  });
  return {
    event: { type: 'HYPER', start_at: stamp(0), end_at: stamp(120), duration_minutes: 120, max_glucose: 260, min_glucose: 182 },
    observations: [...series.map(([min, value]) => cgm(min, value)), ...extra],
  };
}

test('zones follow the detector thresholds', () => {
  assert.deepEqual([53, 54, 69, 70, 180, 181, 250, 251].map(v => glucoseZone(v).code),
    ['SEVERE_HYPO', 'HYPO', 'HYPO', 'IN_RANGE', 'IN_RANGE', 'HYPER', 'HYPER', 'SEVERE_HYPER']);
});

test('phases: plateau, rise, fall with minutes relative to onset', () => {
  const t = episodeTimeline(context());
  // The plateau ends at the last reading within ±10 mg/dL of its start (119 at -15).
  assert.deepEqual(t.phases.map(p => [p.trend, p.from_min, p.to_min]), [['STABLE', -160, -15], ['RISE', -15, 60], ['FALL', 60, 200]]);
  assert.equal(t.phases[1].end_zone, 'SEVERE_HYPER');
  assert.equal(t.peak.value, 260);
  assert.deepEqual(t.crossings.filter(c => c.direction === 'UP').map(c => c.text), ['intră în hiperglicemie (>180)', 'intră în hiperglicemie severă (>250)']);
});

test('small noise does not create phases; reversals >= 20 mg/dL do', () => {
  const noisy = [0, 5, 10, 15, 20, 25].map((min, i) => ({ min, value: 120 + (i % 2 ? 8 : 0) }));
  assert.deepEqual(turningPoints(noisy).map(p => p.min), [0, 25]);
  const zigzag = [[0, 100], [5, 140], [10, 110], [15, 150]].map(([min, value]) => ({ min, value }));
  assert.deepEqual(turningPoints(zigzag).map(p => p.min), [0, 5, 10, 15]);
});

test('threshold flicker shorter than 15 min is not reported as a crossing', () => {
  const values = [[0, 75], [5, 68], [10, 74], [15, 80], [20, 66], [25, 62], [30, 60], [35, 58], [40, 60]];
  const t = episodeTimeline(context([], values));
  assert.deepEqual(t.crossings.filter(c => c.text.includes('hipoglicemie (')).map(c => [c.min, c.direction]), [[20, 'DOWN']]);
});

test('gaps split phases and are reported; conflicting readings are unknown', () => {
  const values = [[0, 100], [5, 100], [40, 200], [45, 200]];
  const t = episodeTimeline(context([cgm(45, 210)], values));
  // The conflicting pair at +45 (200 vs 210) becomes a missing reading.
  assert.deepEqual(t.gaps, [{ from_min: 5, to_min: 40 }, { from_min: 40, to_min: 45 }]);
  assert.ok(t.phases.every(p => p.to_min <= 5 || p.from_min >= 40));
});

test('treatments carry glucose at time and preceding 30 min trend', () => {
  const extra = [{ id: 'b1', kind: 'delivered_bolus', at: stamp(-40), value: 4, unit: 'U' },
    { id: 'c1', kind: 'recorded_carbs_raw', at: stamp(-40), value: 45, unit: 'source-unit-unknown' }];
  const t = episodeTimeline(context(extra));
  assert.deepEqual(t.treatments.map(r => [r.kind, r.min, r.glucose_at, r.delta_previous_30m]), [['BOLUS', -40, 110, 0], ['CARBS', -40, 110, 0]]);
  const facts = timelineFacts(t);
  assert.deepEqual(facts.map(f => f.id), facts.map((_, i) => `F${i + 1}`));
  assert.match(timelineText(t), /bolus 4 U; glicemia 110 mg\/dL, 0 mg\/dL în ultimele 30 min/);
  assert.match(timelineText(t), /creștere de la 119 la 260 mg\/dL \(\+1\.9 mg\/dL\/min\), din zona țintă/);
});

test('glossary defines every taxonomy label and keeps over/under direction explicit', () => {
  assert.deepEqual(Object.keys(LABEL_GLOSSARY).sort(), ANNOTATION_TAXONOMY.map(x => x.label).sort());
  assert.match(LABEL_GLOSSARY.CARBOHYDRATE_OVERESTIMATION, /prea multă insulină/);
  assert.match(glossaryText(['BOLUS_AFTER_MEAL']), /^- BOLUS_AFTER_MEAL: /);
});
