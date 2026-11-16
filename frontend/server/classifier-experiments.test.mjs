import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ClassifierExperiments } from './classifier-experiments.mjs';
import { createAppServer } from './index.mjs';

test('experiment reader skips unfinished runs, rejects traversal and keeps review notes separate', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'classifier-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ClassifierExperiments(directory);
  assert.deepEqual(await store.list(), { runs: [] });
  const folder = path.join(directory, 'runs', 'run-1');
  await mkdir(folder, { recursive: true });
  await mkdir(path.join(directory, 'runs', 'unfinished'));
  const report = { run_id: 'run-1', classifier: { macro_f1: .1 } };
  for (const [name, value] of Object.entries({ report, predictions: [{ episode_id: '../episode', actual: ['A'], probabilities: { A: .2 } }], benchmark: { labels: ['A'] } })) {
    await writeFile(path.join(folder, name + '.json'), JSON.stringify(value));
  }
  assert.deepEqual((await store.list()).runs, [report]);
  await assert.rejects(store.get('../run-1'), /invalid/);
  await assert.rejects(store.saveReview({ run_id: 'run-1', episode_id: 'not-in-run', reason: 'checked', note: '' }), /aparține/);
  await assert.rejects(store.saveReview({ run_id: 'run-1', episode_id: '../episode', reason: 'bad', note: '' }), /invalid/);
  const before = await readFile(path.join(folder, 'report.json'), 'utf8');
  await store.saveReview({ run_id: 'run-1', episode_id: '../episode', reason: 'annotation', note: 'Missing label' });
  const reopened = new ClassifierExperiments(directory);
  assert.equal((await reopened.reviews('run-1')).notes['../episode'].note, 'Missing label');
  assert.equal(await readFile(path.join(folder, 'report.json'), 'utf8'), before);
  assert.deepEqual((await store.get('run-1')).predictions[0].actual, ['A']);
});

test('classifier routes require local session and expose stored runs and review notes', async t => {
  const calls = [];
  const experiments = {
    list: async () => ({ runs: [{ run_id: 'run-1' }] }),
    get: async id => ({ report: { run_id: id } }),
    reviews: async () => ({ notes: {} }),
    saveReview: async body => { calls.push(body); return { reason: body.reason }; },
  };
  const app = createAppServer({ connector: { status: () => ({ state: 'idle' }), disconnect: async () => {} }, experiments });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal((await fetch(base + '/api/classifier/runs')).status, 401);
  const status = await fetch(base + '/api/carelink/status');
  const Cookie = status.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await (await fetch(base + '/api/classifier/runs', { headers: { Cookie } })).json(), { runs: [{ run_id: 'run-1' }] });
  const body = { run_id: 'run-1', episode_id: 'e', reason: 'annotation', note: 'Check' };
  const options = { method: 'POST', headers: { Cookie, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  assert.equal((await fetch(base + '/api/classifier/review', { ...options, headers: { ...options.headers, Origin: 'https://example.com' } })).status, 403);
  assert.deepEqual(await (await fetch(base + '/api/classifier/run', options)).json(), { report: { run_id: 'run-1' } });
  assert.deepEqual(await (await fetch(base + '/api/classifier/reviews', options)).json(), { notes: {} });
  assert.equal((await fetch(base + '/api/classifier/review', options)).status, 200);
  assert.deepEqual(calls, [body]);
});

test('model suggestions use the latest per-type run and refuse evaluation participants', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'classifier-suggest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ClassifierExperiments(directory, path.join(directory, 'missing-bundle.json'));
  const document = patient => ({ episode_id: 'e', patient_id: patient, annotation_status: 'draft', linkage_status: 'current',
    context: { event: { type: 'HYPO', start_at: '2020-01-01T10:00:00', end_at: '2020-01-01T10:30:00' }, observations: [], data_availability: {} } });
  assert.equal((await store.suggest(document('p'))).available, false);
  const model = { version: 2, features: ['min_glucose'], labels: ['DEEP'], thresholds: { DEEP: 0.4 },
    submodels: { HYPO: { labels: ['DEEP'], preprocessing: { median: [60], mean: [60], scale: [1] }, weights: [[0], [0], [0]], constants: [null] } } };
  for (const [id, featureSet] of [['run-a', 'per-type'], ['run-b', 'bolus-curve']]) {
    const folder = path.join(directory, 'runs', id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'model.json'), JSON.stringify(model));
    await writeFile(path.join(folder, 'report.json'), JSON.stringify({ run_id: id, feature_set: featureSet, created_at: 'x', train_episodes: 3,
      validation_patients: ['val'], reserved_patients: ['res'] }));
  }
  const result = await store.suggest(document('p'));
  assert.equal(result.run_id, 'run-a');
  assert.deepEqual(result.suggestions.map(r => [r.label, r.suggested]), [['DEEP', true]]);
  for (const patient of ['val', 'res']) assert.match((await store.suggest(document(patient))).reason, /evaluare/);
  assert.match((await store.suggest({ ...document('a'), source_dataset_id: 'carelink_personal' })).reason, /evaluare/);
});

test('model suggestions fall back to the versioned bundle when no local run exists', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'classifier-bundle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bundle = path.join(directory, 'episode-classifier.json');
  const store = new ClassifierExperiments(path.join(directory, 'experiments'), bundle);
  const document = patient => ({ episode_id: 'e', patient_id: patient, annotation_status: 'draft', linkage_status: 'current',
    context: { event: { type: 'HYPO', start_at: '2020-01-01T10:00:00', end_at: '2020-01-01T10:30:00' }, observations: [], data_availability: {} } });
  const model = { version: 2, features: ['min_glucose'], labels: ['DEEP'], thresholds: { DEEP: 0.4 },
    submodels: { HYPO: { labels: ['DEEP'], preprocessing: { median: [60], mean: [60], scale: [1] }, weights: [[0], [0], [0]], constants: [null] } } };
  assert.equal((await store.suggest(document('p'))).available, false);
  await writeFile(bundle, JSON.stringify({ run_id: 'bundled', feature_set: 'per-type', created_at: 'x', train_episodes: 3,
    validation_patients: ['val'], reserved_patients: ['res'], model }));
  const result = await store.suggest(document('p'));
  assert.equal(result.run_id, 'bundled');
  assert.deepEqual(result.suggestions.map(r => [r.label, r.suggested]), [['DEEP', true]]);
  for (const patient of ['val', 'res']) assert.match((await store.suggest(document(patient))).reason, /evaluare/);
  // A local run takes precedence over the bundle.
  const folder = path.join(directory, 'experiments', 'runs', 'local');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'model.json'), JSON.stringify(model));
  await writeFile(path.join(folder, 'report.json'), JSON.stringify({ run_id: 'local', feature_set: 'per-type', created_at: 'x', train_episodes: 3,
    validation_patients: [], reserved_patients: [] }));
  assert.equal((await store.suggest(document('p'))).run_id, 'local');
});
