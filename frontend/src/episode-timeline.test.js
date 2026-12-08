import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeTimeline, timelineFacts, timelineText, turningPoints, glucoseZone, clockAt, mealAnalysis, mealText, episodeStory, episodeSignals } from './episode-timeline.js';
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
  assert.match(timelineText(t), /\[F\d+\] 11:20: bolus 4 U; glicemia 110 mg\/dL, 0 mg\/dL în ultimele 30 min/);
  assert.match(timelineText(t), /debut la 12:00, sfârșit la 14:00 \(120 min\)/);
  assert.doesNotMatch(timelineText(t), /min [+-]\d/);
  assert.match(timelineText(t), /creștere de la 119 la 260 mg\/dL \(\+1\.9 mg\/dL\/min\), din zona țintă/);
});

test('glossary defines every taxonomy label and keeps over/under direction explicit', () => {
  assert.deepEqual(Object.keys(LABEL_GLOSSARY).sort(), ANNOTATION_TAXONOMY.map(x => x.label).sort());
  assert.match(LABEL_GLOSSARY.CARBOHYDRATE_OVERESTIMATION, /prea multă insulină/);
  assert.match(glossaryText(['BOLUS_AFTER_MEAL']), /^- BOLUS_AFTER_MEAL: /);
});

test('clock times mark readings on another day', () => {
  const t = episodeTimeline(context());
  assert.deepEqual([clockAt(t, -40), clockAt(t, 0), clockAt(t, 12 * 60 + 5), clockAt(t, -13 * 60)], ['11:20', '12:00', '00:05 (ziua următoare)', '23:00 (ziua anterioară)']);
});

test('meal analysis: too much insulin pattern, effects cut at the next meal, readable story', () => {
  // Flat 120, meal + bolus at -60, fall to 58 by +60 without a rise, second meal at +90 then rise.
  const values = Array.from({ length: 61 }, (_, i) => { const min = -120 + i * 5;
    return [min, min <= -60 ? 120 : min <= 60 ? Math.round(120 - (min + 60) * 62 / 120) : Math.min(200, 58 + (min - 60) * 2)]; });
  const extra = [['b1', 'delivered_bolus', -60, 6], ['c1', 'recorded_carbs', -60, 45], ['b2', 'delivered_bolus', 90, 6], ['c2', 'recorded_carbs', 90, 50]]
    .map(([id, kind, min, value]) => ({ id, kind, at: stamp(min), value, unit: kind === 'delivered_bolus' ? 'U' : 'g' }));
  const t = episodeTimeline(context(extra, values));
  const [first, second] = mealAnalysis(t);
  assert.deepEqual([first.at, first.ratio_g_per_u, first.glucose_at, first.peak, first.low.value, first.hypo_at, first.observed_until], ['11:00', 7.5, 120, null, 58, '12:40', '13:30']);
  assert.equal(mealText(first), '11:00 masă 45 g + bolus 6 U (1 U la 7.5 g): glicemia 120, stabilă; coboară până la 58 la 13:00 (după 120 min); hipoglicemie de la 12:40; urmărit doar până la 13:30, când urmează altă masă sau alt bolus.');
  assert.equal(second.next_treatment_within_4h, false);
  const story = episodeStory(t);
  assert.deepEqual(story.filter(r => r.treatment).map(r => `${r.at} ${r.text}`), ['11:00 masă 45 g + bolus 6 U, glicemia 120 stabilă', '13:30 masă 50 g + bolus 6 U, glicemia 118 în creștere (+60 în 30 min)']);
  assert.ok(story.some(r => /^scade de la 110 la 58 mg\/dL \(hipoglicemie de la 12:40\)$/.test(r.text)));
});

test('signals: too much insulin, rise from hypo without a meal, late bolus, stacked insulin', () => {
  const series = (points, step = 5) => points.flatMap(([from, to, a, b], k) => Array.from({ length: (to - from) / step + (k === points.length - 1 ? 1 : 0) }, (_, i) => [from + i * step, Math.round(a + (b - a) * i * step / (to - from))]));
  const record = (id, kind, min, value) => ({ id, kind, at: stamp(min), value, unit: kind === 'delivered_bolus' ? 'U' : 'g' });
  // 45 g + 6 U at -120 with glucose flat at 120 -> falls to 58, rises from the hypo well before the meal at +60.
  const values = series([[-180, -120, 120, 120], [-120, 0, 120, 58], [0, 120, 58, 200], [120, 240, 200, 200]]);
  const t = episodeTimeline(context([record('b1', 'delivered_bolus', -120, 6), record('c1', 'recorded_carbs', -120, 45),
    record('b0', 'delivered_bolus', -170, 2), record('b2', 'delivered_bolus', 60, 6), record('c2', 'recorded_carbs', 60, 50)], values));
  const codes = episodeSignals(t).map(s => s.code);
  assert.ok(codes.includes('TOO_MUCH_INSULIN'));
  assert.ok(codes.includes('HYPO_TREATMENT_RISE'));
  assert.ok(codes.includes('STACKED_INSULIN'));
  assert.ok(!codes.includes('UNRECORDED_RISE'));
  assert.match(episodeSignals(t).find(s => s.code === 'HYPO_TREATMENT_RISE').text, /pornește din hipoglicemie \(58 mg\/dL\).*s-a adăugat masa de la 13:00 \(50 g, 6 U\)/);
  // Meal recorded 21 min after a rise from a hypo: the meal corrected the hypo, bolus late; both hypotheses named.
  const hypoMeal = episodeTimeline(context([record('b4', 'delivered_bolus', 21, 6), record('c4', 'recorded_carbs', 21, 50)], values));
  const hypoCodes = episodeSignals(hypoMeal).map(s => s.code);
  assert.ok(hypoCodes.includes('HYPO_MEAL_LATE_BOLUS') && !hypoCodes.includes('HYPO_TREATMENT_RISE'));
  assert.match(episodeSignals(hypoMeal).find(s => s.code === 'HYPO_MEAL_LATE_BOLUS').text, /după 21 min: probabil masa a corectat și hipoglicemia.*Datele nu arată/);
  // Eating first, bolus 40 min after the rise started -> late bolus, not an unrecorded meal.
  const late = episodeTimeline(context([record('b3', 'delivered_bolus', 40, 5), record('c3', 'recorded_carbs', 40, 50)],
    series([[-60, 0, 110, 110], [0, 90, 110, 230], [90, 240, 230, 120]])));
  assert.deepEqual(episodeSignals(late).map(s => s.code).filter(c => c !== 'GOOD_DOSE_SPIKE'), ['LATE_BOLUS']);
});
