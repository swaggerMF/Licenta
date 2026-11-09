import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceBgSchema, parseReplaceBgRow, replaceBgLines, trainingCsv, treatmentCsv } from './replace-bg.js';
const header = 'RecID|ParentHDeviceUploadsID|PtID|SiteID|DeviceDtTmDaysFromEnroll|DeviceTm|DexInternalDtTmDaysFromEnroll|DexInternalTm|RecordType|GlucoseValue';
const schema = replaceBgSchema(header);
const line = '1655236|782|183|12|-6|05:35:41|-6|12:37:02|CGM|162.00';
test('actual schema preserves participant, relative day and device time', () => {
  assert.deepEqual(parseReplaceBgRow(line, schema), { participant: '183', day: -6, time: '05:35:41', minute: 335 + 41 / 60, bg: 162, event: 'NONE', recordId: '1655236' });
  assert.throws(() => replaceBgSchema('PtID|Glucose'), /HDeviceCGM/);
});
test('invalid readings rejected; missing glucose stays missing', () => {
  for (const bad of [line.replace('05:35:41', '24:00:00'), line.replace('|-6|05:', '||05:'), line.replace('162.00', '-1'), line.replace('162.00', '12junk'), line.replace('|CGM|', '|BGM|')]) assert.equal(parseReplaceBgRow(bad, schema), null);
  assert.equal(parseReplaceBgRow(line.replace('162.00', ''), schema).bg, null);
});
test('stream keeps offsets across chunk boundaries, CRLF and unterminated final line', async () => {
  const text = `${header}\r\n${(line + '\r\n').repeat(16000)}${line}`;
  const blob = new Blob([text]);
  let count = 0;
  for await (const part of replaceBgLines(blob)) {
    if (count % 1000 === 0 || part.end === blob.size) assert.equal(await blob.slice(part.start, part.end).text(), part.line + (part.end === blob.size ? '' : '\r\n'));
    count++;
  }
  assert.equal(count, 16002);
});
test('export preserves participant separation, missing values and relative time', () => {
  const first = parseReplaceBgRow(line, schema);
  const csv = trainingCsv([first, { ...first, participant: '184', bg: null }]);
  assert.match(csv, /"183","-6","05:35:41","162"/);
  assert.match(csv, /"184","-6","05:35:41",""/);
});
test('worker index and selection isolate subjects, remove duplicates, retain conflicts', async () => {
  const messages = [];
  globalThis.self = { postMessage: value => messages.push(value) };
  await import('./replace-bg.worker.js');
  const file = new Blob([header + '\n' + [line, line, line.replace('162.00', '163.00'), line.replace('|183|', '|184|')].join('\n')]);
  await self.onmessage({ data: { type: 'index', file } });
  assert.equal(messages.at(-1).participants.length, 2);
  await self.onmessage({ data: { type: 'day', participant: '183', day: -6, requestId: 1 } });
  const result = messages.at(-1);
  assert.equal(result.entries.length, 2);
  assert.equal(result.duplicates, 1);
  assert.equal(result.conflicts, 1);
  assert.ok(result.entries.every(row => row.participant === '183'));
  const mealHeader = 'RecID|PtId|DeviceDtTmDaysFromEnroll|DeviceTm|CarbInput|RecommendedNet|ParentHDeviceBolusID';
  const meal = new Blob([mealHeader + '\n11|183|-6|05:35:41|25|9|22\n12|184|-6|05:35:41|50|10|23']);
  await self.onmessage({ data: { type: 'index', files: [meal] } });
  assert.equal(messages.at(-1).sources.length, 2);
  const bolus = new Blob(['RecID|PtID|DeviceDtTmDaysFromEnroll|DeviceTm|BolusType|Normal|Extended|ExpectedNormal\n22|183|-6|05:36:00|dual/square|2|.5|10\n23|183|-6|05:36:00|normal|2.5||']);
  await self.onmessage({ data: { type: 'index', files: [bolus] } });
  await self.onmessage({ data: { type: 'day', participant: '183', day: -6, requestId: 2 } });
  assert.equal(messages.at(-1).entries.length, 2);
  assert.equal(messages.at(-1).treatments.length, 3);
  assert.equal(messages.at(-1).treatments[0].bolusId, '22');
  assert.equal(messages.at(-1).treatments[1].units, 2.5);
  await self.onmessage({ data: { type: 'index', files: [meal] } });
  assert.equal(messages.at(-1).sources.length, 3, 'reimport replaces its own table');
  await self.onmessage({ data: { type: 'index', files: [new Blob(['bad'])] } });
  assert.equal(messages.at(-1).type, 'error');
  await self.onmessage({ data: { type: 'day', participant: '183', day: -6, requestId: 3 } });
  assert.equal(messages.at(-1).treatments.length, 3, 'bad import does not erase old sources');
  delete globalThis.self;
});

test('treatments preserve unknown amounts, source units, basal duration and actual bolus components', () => {
  const parse = (header, row) => parseReplaceBgRow(row, replaceBgSchema(header));
  const prefix = 'RecID|PtID|DeviceDtTmDaysFromEnroll|DeviceTm|';
  const values = '1|183|-1|23:30:00|';
  const bolus = parse(prefix + 'BolusType|Normal|Extended|ExpectedNormal|Duration', values + 'square||.75|5|6750000');
  assert.equal(bolus.units, .75);
  assert.equal(bolus.raw.Duration, '6750000');
  assert.equal(parse(prefix + 'BolusType|Normal|ExpectedNormal', values + 'normal||5').units, null);
  assert.equal(parse(prefix + 'BolusType|InjValue|Insulin', values + 'Injected|3|Aspart').units, 3);
  const basal = parse(prefix + 'BasalType|Rate|Duration|SuprRate', values + 'suspend||7200000|.8');
  assert.equal(basal.rate, null, 'suppressed rate is not active rate');
  assert.equal(basal.durationMs, 7200000);
  assert.equal(parse(prefix + 'BasalType|Rate|Duration', values + 'temp|0|0').rate, 0);
  assert.equal(parse(prefix + 'CarbInput|RecommendedNet', values + '|4'), null);
  assert.equal(parse(prefix + 'CarbInput|RecommendedNet', values + '0|4'), null);
  const meal = parse(prefix + 'CarbInput|RecommendedNet', values + '25|4');
  assert.equal(meal.carbs, 25);
  assert.equal(meal.units, undefined);
  const csv = treatmentCsv([meal, bolus, basal]);
  assert.match(csv, /carb_input_raw/);
  assert.match(csv, /basal_duration_ms/);
  assert.match(csv, /7200000/);
  assert.match(csv, /RecommendedNet/);
});

test('default selection prefers glucose days over earlier treatment-only days', async () => {
  const { selectGlucoseDay } = await import('./replace-bg.js');
  const participants = [
    { id: '1', days: [{ day: -10, glucoseCount: 0 }] },
    { id: '2', days: [{ day: -9, glucoseCount: 0 }, { day: 0, glucoseCount: 200 }, { day: 1, glucoseCount: 100 }] },
  ];
  assert.deepEqual(selectGlucoseDay(participants), { participant: '2', day: '0' });
  assert.deepEqual(selectGlucoseDay(participants, '2', '-9'), { participant: '2', day: '0' });
  assert.deepEqual(selectGlucoseDay(participants, '2', '1'), { participant: '2', day: '1' });
  assert.deepEqual(selectGlucoseDay(participants, '1'), { participant: '1', day: '-10' });
});
