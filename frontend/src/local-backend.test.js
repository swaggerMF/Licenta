import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseSensorCsv, parseCareLinkCsv } from './carelink-csv.js';
import { sha256Hex } from './sha256.js';
import { createHash } from 'node:crypto';
import { MemoryKV } from './local-backend/kv.js';
import { LocalAnnotationStore } from './local-backend/annotation-store.js';
import { createLocalBackend } from './local-backend/index.js';
import { AnnotationStore } from '../server/annotation-store.mjs';
import { detectGlycemicEvents } from './glycemic.js';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';

const root = new URL('../../', import.meta.url);
const row = (date, time, bg, event = '') => {
  const fields = Array(54).fill('');
  fields[0] = '1'; fields[1] = date; fields[2] = time; fields[34] = bg; fields[51] = event;
  return fields.join(';');
};
const csv = (rows, { crlf = false } = {}) => ['Name;Patient', ';Pump;', `-------;Sensor;x`, 'Index;Date;Time;...header', ...rows].join(crlf ? '\r\n' : '\n');
const EDGE_ROWS = [
  row('2024/02/29', '10:00:00', '120'), row('2023/02/29', '10:00:00', '120'), row('2024/1/5', '7:05:09', '95', 'SENSOR_CAL'),
  row('2024/13/01', '10:00:00', '100'), row('2024/01/01', '24:00:00', '100'), row('2024/01/01', '10:60:00', '100'),
  row('2024-01-01', '10:00:00', '100'), row('2024/01/01', '10:00:00', ''), row('2024/01/01', '10:05:00', '12a'),
  row('2024/01/01', '10:10:00', '-5'), row('2024/01/01', '10:15:00', '+5'), row('2024/01/01', '10:20:00', '4294967296'),
  row('2024/01/01', '10:25:00', '180', 'A "quoted" \\ event'), 'too;few;fields', '',
];

test('JS sensor parser matches the C++ parser, including malformed rows and CRLF files', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ted-csv-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binary = path.join(dir, 'parser');
  try { execFileSync('g++', ['-std=c++20', '-O2', new URL('main.cpp', root).pathname, '-o', binary], { stdio: 'ignore' }); }
  catch { t.skip('g++ unavailable'); return; }
  const inputs = [csv(EDGE_ROWS), csv(EDGE_ROWS, { crlf: true }), 'no sensor section'];
  const real = new URL('in.csv', root);
  if (existsSync(real)) inputs.push(await readFile(real, 'utf8'));
  for (const [index, text] of inputs.entries()) {
    const file = path.join(dir, `input-${index}.csv`);
    await writeFile(file, text);
    const expected = JSON.parse(execFileSync(binary, [file, '--json'], { maxBuffer: 50 * 1024 * 1024 }).toString());
    assert.deepEqual(parseSensorCsv(text), expected, `input ${index}`);
  }
});

test('CareLink CSV import rejects files without sensor readings', () => {
  assert.throws(() => parseCareLinkCsv('a;b;c'), /senzor/);
  assert.throws(() => parseCareLinkCsv(csv(['too;few'])), /date valide/);
  assert.equal(parseCareLinkCsv(csv([row('2024/01/01', '10:00:00', '100')])).length, 1);
});

test('sha256Hex equals node:crypto for ASCII, multi-byte text and block boundaries', () => {
  for (const text of ['', 'abc', 'ăîșțâ'.repeat(40), 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), JSON.stringify({ a: [1, null, 'ț'] })]) {
    assert.equal(sha256Hex(text), createHash('sha256').update(text).digest('hex'));
  }
});

// Same scripted operations on the SQLite store (desktop) and the IndexedDB-style store (Android).
const documentFor = (id, start, end, patient = 'p1') => ({ episode_id: `ann-${id.repeat(64).slice(0, 64)}`, patient_id: patient, source_dataset_id: 'd1',
  episode_type: 'HYPER', context: { event: { start_at: start, end_at: end } }, linkage_status: 'current', revision: 1, updated_at: '2024-01-01T00:00:00.000Z', note: id });
const normalize = value => JSON.parse(JSON.stringify(value, (key, item) => ['updated_at', 'saved_at'].includes(key) ? 'T' : item));
async function script(store) {
  const log = [];
  const a = documentFor('a', '2024-01-01T10:00:00', '2024-01-01T11:00:00');
  const b = documentFor('b', '2024-01-01T10:30:00', '2024-01-01T12:00:00');
  const c = documentFor('c', '2024-01-01T10:30:00', '2024-01-01T12:00:00', 'p2');
  log.push(await store.register(a, 'import-1'));
  log.push(await store.register(a, 'import-2'));
  log.push(await store.register(b, 'import-1'));
  log.push(await store.register(c, 'import-1'));
  log.push(await store.related(a));
  const current = await store.get(a.episode_id);
  log.push(await store.save({ ...current, note: 'edited', linkage_status: 'current', revision: current.revision + 1 }, current.revision));
  log.push(await store.save({ ...current, note: 'stale' }, current.revision).then(() => 'saved', () => 'rejected'));
  log.push(await store.history(a.episode_id));
  await store.delete(b.episode_id);
  log.push(await store.list(), await store.history(b.episode_id), await store.get(b.episode_id));
  return normalize(log);
}

test('local annotation store behaves like the SQLite store', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ted-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let expected;
  try { expected = await script(new AnnotationStore(path.join(dir, 'episodes.sqlite'))); }
  catch (error) { if (/SQLite indisponibil/.test(error.message)) { t.skip('sqlite3 unavailable'); return; } throw error; }
  assert.deepEqual(await script(new LocalAnnotationStore(new MemoryKV())), expected);
});

test('local backend imports CSV, persists entries and runs the annotation workflow without a server', async () => {
  const kv = new MemoryKV();
  const backend = createLocalBackend({ kv, aiSettings: () => ({ enabled: false }) });
  assert.equal((await backend.handle('/api/carelink/status')).standalone, true);
  await assert.rejects(backend.handle('/api/carelink/login', {}), /Importă CSV/);
  const imported = await backend.handle('/api/import', { csv: csv([row('2024/01/01', '10:00:00', '100'), row('2024/01/02', '10:00:00', '250')]) });
  assert.equal(imported.importedLatest, '2024-01-02');
  // A fresh backend over the same storage sees the data, as after restarting the app.
  const restarted = createLocalBackend({ kv, aiSettings: () => ({ enabled: false }) });
  assert.equal((await restarted.handle('/api/carelink/entries')).entries.length, 2);

  const entries = syntheticEntries();
  const eventId = detectGlycemicEvents(entries).events[0].event_id;
  const classified = await restarted.handle('/api/glycemic/classify', { entries, event_id: eventId });
  assert.equal(classified.status, 'disabled');
  const opened = await restarted.handle('/api/annotations/open', { entries, event_id: eventId, patient_id: 'me', source_dataset_id: 'carelink' });
  const saved = await restarted.handle('/api/annotations/save', { episode_id: opened.document.episode_id, revision: opened.document.revision,
    explanation: 'Am mâncat mai târziu.', language: 'ro', status: 'draft', annotations: [], reported_facts: [] });
  assert.equal(saved.document.revision, 2);
  assert.equal((await restarted.handle('/api/annotations/history', { episode_id: opened.document.episode_id })).revisions.length, 2);
  await assert.rejects(restarted.handle('/api/annotations/suggest', { episode_id: saved.document.episode_id, revision: saved.document.revision }), /Ollama/);
  assert.equal((await restarted.handle('/api/annotations/list', {})).episodes.length, 1);

  await restarted.handle('/api/local/clear', {});
  assert.equal((await restarted.handle('/api/carelink/entries')).entries.length, 0);
  assert.equal((await restarted.handle('/api/annotations/list', {})).episodes.length, 0);
});
