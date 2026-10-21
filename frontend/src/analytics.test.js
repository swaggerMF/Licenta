import test from 'node:test';
import assert from 'node:assert/strict';
import { alignTreatmentMarkers, activeInsulin, episodes, parseTreatments, stamp, summary } from './analytics.js';
import { mergeEntries } from './data.js';
const reading = (time, bg, date = '2026-10-20') => ({ date, time, bg, event: 'NONE' });
test('TIR includes boundaries; CV uses population deviation and unrounded mean', () => {
  const values = [reading('12:00:00', 70), reading('12:05:00', 180), reading('12:10:00', 50), reading('12:15:00', 200)];
  const data = summary([...values, values[0], reading('12:20:00', null), reading('12:25:00', 0), { ...values[0], kind: 'meal', carbs: 30 }]);
  assert.equal(data.count, 4);
  assert.equal(data.tir, 50);
  assert.equal(data.mean, 125);
  assert.ok(Math.abs(data.cv - Math.sqrt(4325) / 125 * 100) < 1e-9);
  assert.equal(summary([reading('12:00:00', null)]), null);
  assert.equal(summary([reading('12:00:00', 100)]).cv, 0);
});
test('episodes cross midnight but split on missing data, gaps, normal values and type changes', () => {
  const result = episodes([
    reading('23:55:00', 200), reading('00:00:00', 210, '2026-10-21'),
    reading('00:05:00', null, '2026-10-21'), reading('00:10:00', 220, '2026-10-21'),
    reading('00:30:00', 230, '2026-10-21'), reading('00:35:00', 60, '2026-10-21'),
    reading('00:40:00', 70, '2026-10-21'), reading('00:45:00', 65, '2026-10-21'),
  ].reverse());
  assert.deepEqual(result.map(e => e.type), ['high', 'high', 'high', 'low', 'low']);
  assert.equal(result[0].end - result[0].start, 5 * 60000);
  assert.equal(result[0].count, 2);
  assert.equal(result[0].max, 210);
});
test('active insulin includes prior-day boluses, sums residual doses and excludes future and expired doses', () => {
  const events = [
    { ...reading('23:00:00', null), kind: 'insulin', units: 4 },
    { ...reading('00:00:00', null, '2026-10-21'), kind: 'insulin', units: 2 },
    { ...reading('02:00:00', null, '2026-10-21'), kind: 'insulin', units: 10 },
    { ...reading('22:00:00', null), kind: 'insulin', units: 20 },
    { ...reading('00:00:00', null, '2026-10-21'), kind: 'meal', carbs: 50 },
  ];
  const at = stamp(reading('01:00:00', null, '2026-10-21'));
  assert.ok(Math.abs(activeInsulin(events, at, 3) - 8 / 3) < 1e-9);
  assert.equal(activeInsulin(events, at, 0), null);
  assert.equal(activeInsulin(events, at, NaN), null);
  assert.equal(activeInsulin([], at, 3), 0);
});
test('pump import uses delivered insulin only, parses decimal commas, and merges overlapping imports', () => {
  const csv = ['----;Device;Pump;serial;---',
    'Index;Date;Time;Bolus Volume Selected (U);Bolus Volume Delivered (U);BWZ Carb Input (grams);Bolus Source',
    '1;2026/10/20;12:00:00;4;;;',
    '2;2026/10/20;12:01:00;;3,5;;CORRECTION',
    '3;2026/10/20;11:59:00;;;40,00;',
    '4;2026/02/30;11:59:00;;5;;',
    '----;Sensor;---', '5;2026/10/20;12:01:00;;3,5;;'].join('\n');
  const events = parseTreatments(csv);
  assert.equal(events.length, 2);
  assert.equal(events[0].units, 3.5);
  assert.equal(events[1].carbs, 40);
  assert.equal(mergeEntries(events, events).length, 2);
});


test('automatic insulin totals never become boluses or active insulin, including legacy imports', () => {
  const csv = ['----;Device;Pump;serial;---',
    'Index;Date;Time;Bolus Volume Delivered (U);Bolus Source',
    '1;2026/10/20;00:00:00;22,047;CLOSED_LOOP_AUTO_INSULIN',
    '2;2026/10/20;00:00:00;2;CLOSED_LOOP_AUTO_CORRECTION',
    '3;2026/10/20;12:00:00;22;MANUAL'].join('\n');
  const parsed = parseTreatments(csv);
  assert.deepEqual(parsed.map(e => e.units), [2, 22]);
  const legacy = { ...reading('00:00:00', null), kind: 'insulin', units: 22.047, description: 'CLOSED_LOOP_AUTO_INSULIN' };
  assert.equal(activeInsulin([legacy], stamp(legacy), 4), 0);
  assert.deepEqual(mergeEntries([legacy], parsed), parsed);
  assert.deepEqual(mergeEntries(parsed, [legacy]), parsed);
});


test('chart pairs nearby later boluses once without changing delivery time or insulin calculations', () => {
  const meal = { ...reading('12:00:00', null), kind: 'meal', carbs: 40, minute: 720 };
  const bolus = { ...reading('12:05:00', null), kind: 'insulin', units: 4, minute: 725 };
  const extra = { ...bolus, time: '12:06:00', minute: 726 };
  const markers = alignTreatmentMarkers([extra, bolus, meal]);
  assert.equal(markers[1].markerMinute, 720);
  assert.equal(markers[1].minute, 725);
  assert.equal(markers[1].time, '12:05:00');
  assert.equal(markers[2].markerMinute, undefined);
  assert.equal(bolus.markerMinute, undefined);
  assert.equal(activeInsulin(markers, stamp(bolus), 4), 4);
  assert.equal(alignTreatmentMarkers([meal, { ...bolus, minute: 736 }])[1].markerMinute, undefined);
  assert.equal(alignTreatmentMarkers([meal, { ...bolus, minute: 735 }])[1].markerMinute, 720);
  assert.equal(alignTreatmentMarkers([meal, { ...bolus, minute: 719 }])[0].markerMinute, undefined);
});
