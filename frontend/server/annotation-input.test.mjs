import test from 'node:test';
import assert from 'node:assert/strict';
import { compactAnnotationContext } from './annotation-input.mjs';
import { detectGlycemicEvents, extractEventContext } from '../src/glycemic.js';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';

function fixture() {
  const entries = syntheticEntries().filter(row => !row.kind);
  const event = detectGlycemicEvents(entries).events[0];
  return { episode_id: 'synthetic', episode_type: event.type, context: extractEventContext(entries, event) };
}

test('target recovery and curve remain visible without meals or boluses, independently of the surrounding window', () => {
  const doc = fixture();
  doc.context.data_availability.cgm_window_complete = false;
  // A separate later excursion must not replace recovery of the target episode.
  doc.context.observations.push({ id: 'later-peak', kind: 'cgm', value: 350, unit: 'mg/dL', at: '2026-07-24T15:00:00' });
  const input = compactAnnotationContext(doc);
  assert.equal(input.episode.recovery_observed, true);
  assert.equal(input.episode.recovery_glucose, 110);
  assert.equal(input.episode.end_glucose, 200);
  assert.equal(input.episode.recovery_minute, 65);
  assert.equal(input.data_availability.cgm_window_complete, false);
  assert.ok(input.episode_glucose.length <= 12);
  assert.ok(input.episode_glucose.every(point => point.minute >= 0 && point.minute <= input.episode.end_minute));
  assert.ok(input.episode_glucose.every(point => point.value < 350));
  assert.ok(input.observations.some(o => o.id === 'later-peak'));
  assert.ok(input.observations.some(o => o.minute === 65 && o.value === 110));
  assert.ok(input.observations.every(o => o.kind === 'cgm'));
});

test('missing recovery is preserved as unknown rather than synthesized from a later sample', () => {
  const doc = fixture();
  doc.context.event.recovery_at = null;
  doc.context.event.data_quality.recovery_observed = false;
  doc.context.event.data_quality.end_reason = 'end_of_data';
  const input = compactAnnotationContext(doc);
  assert.equal(input.episode.recovery_observed, false);
  assert.equal(input.episode.recovery_minute, null);
  assert.equal(input.episode.recovery_glucose, null);
});

test('target samples preserve original measurements and cap the curve size', () => {
  const doc = fixture();
  const input = compactAnnotationContext(doc);
  const points = doc.context.observations.filter(o => o.kind === 'cgm' && o.at >= doc.context.event.start_at && o.at <= doc.context.event.end_at);
  assert.equal(input.episode_glucose[0].value, points[0].value);
  assert.equal(input.episode_glucose.at(-1).value, points.at(-1).value);
  for (const point of input.episode_glucose) assert.ok(points.some(o => o.value === point.value && Math.round((Date.parse(`${o.at}Z`) - Date.parse(`${doc.context.event.start_at}Z`)) / 60000) === point.minute));
});
