import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CareLinkStore } from './carelink-store.mjs';
import { CareLinkClient, configuredCareLinkClient, splitHistoryRange } from './carelink-client.mjs';
import { parseCsvText } from './parser.mjs';
import { parseCsv } from '../src/data.js';

const entry = date => ({ date, time: '12:00:00', bg: 123, event: 'NONE' });
test('default configuration remembers history across instances without environment setup', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'carelink-default-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = configuredCareLinkClient({ env: {}, directory });
  assert.equal(first.status().persistenceEnabled, true);
  await first.addEntries([entry('2026-10-25')]);
  const keyPath = path.join(directory, 'storage.key');
  const key = await readFile(keyPath, 'utf8');
  assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
  const second = configuredCareLinkClient({ env: {}, directory });
  await second.restoreSession(); // Saved history, no login session yet.
  assert.deepEqual(second.entries, first.entries);
  assert.equal(await readFile(keyPath, 'utf8'), key);
  await rm(keyPath);
  assert.throws(() => configuredCareLinkClient({ env: {}, directory }), /original CARELINK_STORAGE_KEY/);
  await assert.rejects(readFile(keyPath));
  const external = configuredCareLinkClient({ env: { CARELINK_STORAGE_KEY: key }, directory });
  await external.restoreSession();
  assert.deepEqual(external.entries, first.entries);
  await assert.rejects(readFile(keyPath)); // External keys are never written locally.
});

test('malformed local keys are never silently regenerated', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'carelink-key-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyPath = path.join(directory, 'storage.key');
  await writeFile(keyPath, 'damaged', { mode: 0o600 });
  assert.throws(() => configuredCareLinkClient({ env: {}, directory }), /Invalid CareLink storage.key/);
  assert.equal(await readFile(keyPath, 'utf8'), 'damaged');
});
async function storage(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'carelink-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'state.enc');
  return { filename, store: new CareLinkStore(filename, 'ab'.repeat(32)) };
}

function browserMock() {
  const locator = { or() { return this; }, and() { return this; }, async all() { return [{ isVisible: async () => true }]; } };
  const empty = { async all() { return []; } };
  let cookies = [{ name: 'auth_tmp_token', value: 'old-token' }];
  let status = 200;
  let options;
  let launchOptions;
  const page = {
    url: () => 'https://carelink.minimed.eu/app/reports', isClosed: () => false,
    on() {}, async goto() {}, frames: () => [page],
    locator: selector => selector.includes('password') ? empty : locator,
    getByRole: () => locator, getByText: () => locator,
  };
  const context = {
    setDefaultTimeout() {}, on() {}, pages: () => [page], newPage: async () => page,
    cookies: async () => cookies,
    storageState: async () => ({ cookies, origins: [] }),
    request: { get: async () => ({ status: () => status === 200 && cookies[0].value === 'old-token' ? 401 : status, dispose: async () => {} }), post: async (url, config) => {
      assert.equal(url, 'https://carelink.minimed.eu/patient/sso/reauth');
      assert.equal(config.maxRedirects, 0);
      assert.equal(config.headers.Authorization, `Bearer ${cookies[0].value}`);
      if (status === 200) cookies = [{ name: 'auth_tmp_token', value: 'rotated-token' }];
      return { status: () => status, dispose: async () => {} };
    } },
  };
  page.context = () => context;
  const browser = { on() {}, close: async () => {}, newContext: async value => { options = value; return context; } };
  return { page, context, browser, launch: async value => { launchOptions = value; return browser; },
    setStatus: value => { status = value; }, getOptions: () => ({ options, launchOptions }) };
}

test('encrypted storage is private, atomic, restartable, and rejects wrong keys/tampering', async t => {
  const { store, filename } = await storage(t);
  assert.equal(await store.read(), null);
  const payload = { session: { token: 'secret-token' }, entries: [entry('2026-10-25')] };
  await store.write(payload);
  assert.ok(!(await readFile(filename, 'utf8')).includes('secret-token'));
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  assert.deepEqual(await new CareLinkStore(filename, 'ab'.repeat(32)).read(), payload);
  await assert.rejects(new CareLinkStore(filename, 'cd'.repeat(32)).read(), /cannot be decrypted/);
  const changed = JSON.parse(await readFile(filename, 'utf8'));
  changed.tag = Buffer.alloc(16).toString('base64');
  await writeFile(filename, JSON.stringify(changed));
  await assert.rejects(store.read(), /cannot be decrypted/);
});

test('restores without visible login, persists renewed cookies, disconnect forgets auth but retains history', async t => {
  const { store } = await storage(t);
  const mock = browserMock();
  await store.write({ session: { origin: 'https://carelink.minimed.eu', storageState: { cookies: [], origins: [] } }, entries: [entry('2026-10-24')], watermark: '2026-10-24T12:00:00' });
  const client = new CareLinkClient({ store, launch: mock.launch });
  client.startScheduler = () => {};
  assert.equal(await client.restoreSession(), true);
  assert.equal(mock.getOptions().launchOptions.headless, true);
  assert.deepEqual(mock.getOptions().options.storageState, { cookies: [], origins: [] });
  assert.equal(client.entries.length, 1);
  assert.equal(await client.refreshAuthentication(), true);
  assert.equal((await store.read()).session.storageState.cookies[0].value, 'rotated-token');
  await client.shutdown();
  assert.ok((await store.read()).session);
  await client.disconnect();
  assert.equal((await store.read()).session, null);
  assert.equal((await store.read()).entries.length, 1);
});

test('renewal rejection requests login without opening a popup; transient failures retain session', async t => {
  const { store } = await storage(t);
  const mock = browserMock();
  const client = new CareLinkClient({ store });
  Object.assign(client, { page: mock.page, context: mock.context, browser: mock.browser, authenticated: true });
  await client.persist();
  mock.setStatus(503);
  await assert.rejects(client.refreshAuthentication(), /temporarily unavailable/);
  assert.equal(client.authenticated, true);
  mock.setStatus(401);
  assert.equal(await client.refreshAuthentication(), false);
  assert.equal(client.context, null);
  assert.equal(client.state, 'idle');
  assert.match(client.message, /solicită autentificarea/);
  assert.ok((await store.read()).session);
});

test('a valid web session does not call legacy renewal or falsely report expiration', async t => {
  const { store } = await storage(t);
  const mock = browserMock();
  const client = new CareLinkClient({ store });
  Object.assign(client, { page: mock.page, context: mock.context, browser: mock.browser, authenticated: true });
  mock.context.request.get = async () => ({ status: () => 200, dispose: async () => {} });
  mock.context.request.post = async () => { assert.fail('Valid sessions must not call legacy reauth'); };
  assert.equal(await client.refreshAuthentication(), true);
  assert.equal(client.authenticated, true);
  assert.ok((await store.read()).session);
});

test('403 verification is not treated as confirmed expiry and preserves the browser', async () => {
  const mock = browserMock();
  const client = new CareLinkClient();
  Object.assign(client, { page: mock.page, context: mock.context, browser: mock.browser, authenticated: true });
  mock.setStatus(403);
  await assert.rejects(client.refreshAuthentication(), /HTTP 403/);
  assert.equal(client.context, mock.context);
  assert.equal(client.authenticated, true);
});

for (const days of [1, 7, 30, 90]) test(`mock historical import covers ${days} days and deduplicates overlap`, async t => {
  const { store } = await storage(t);
  const client = new CareLinkClient({ store });
  const from = '2026-08-01';
  const to = new Date(Date.parse(from) + (days - 1) * 86400000).toISOString().slice(0, 10);
  const chunks = [];
  client.exportRange = async range => { chunks.push(range); await client.addEntries([entry(range.to)]); return true; };
  await client.getHistoricalData({ from, to }, { incremental: true });
  assert.equal(chunks.length, Math.ceil(days / 30));
  assert.equal(chunks[0].from, from);
  assert.equal(chunks.at(-1).to, to);
  const count = client.entries.length;
  await client.getHistoricalData({ from, to }, { incremental: true });
  assert.equal(client.entries.length, count);
  assert.equal((await store.read()).watermark, `${to}T12:00:00`);
});

test('failed chunk preserves the durable checkpoint and a retry starts with local-day overlap', async t => {
  const { store } = await storage(t);
  const client = new CareLinkClient({ store, now: () => new Date('2026-11-03T22:30:00Z') });
  let calls = 0;
  client.exportRange = async range => { if (++calls === 2) throw new Error('unavailable'); await client.addEntries([entry(range.to)]); return true; };
  await assert.rejects(client.getHistoricalData({ from: '2026-08-01', to: '2026-10-29' }, { incremental: true }));
  assert.equal((await store.read()).watermark, '2026-08-30T12:00:00');
  client.refreshAuthentication = async () => true;
  client.getHistoricalData = async range => { assert.deepEqual(range, { from: '2026-08-28', to: '2026-11-03' }); };
  await client.synchronize();
  assert.deepEqual(splitHistoryRange({ from: '2026-03-28', to: '2026-03-30' }), [{ from: '2026-03-28', to: '2026-03-30' }]);
});

test('storage failure and out-of-range CSV cannot advance imported history', async () => {
  const client = new CareLinkClient({ store: { write: async () => { throw new Error('disk full'); } } });
  await assert.rejects(client.addEntries([entry('2026-10-24')]), /disk full/);
  assert.deepEqual(client.entries, []);
  assert.equal(client.revision, 0);
  client.expectedRange = { from: '2026-10-25', to: '2026-10-25' };
  await assert.rejects(client.addEntries([entry('2026-10-24')]), /dates do not match/);
});

test('wrong-key startup and shutdown never overwrite the existing encrypted history', async t => {
  const { store, filename } = await storage(t);
  await store.write({ entries: [entry('2026-10-25')], session: null });
  const original = await readFile(filename, 'utf8');
  const client = new CareLinkClient({ store: new CareLinkStore(filename, 'cd'.repeat(32)) });
  assert.equal(await client.restoreSession(), false);
  await client.shutdown();
  assert.throws(() => client.startLogin(), /cheia originală/);
  await assert.rejects(client.addEntries([entry('2026-10-26')]), /storage is locked/);
  assert.equal(await readFile(filename, 'utf8'), original);
});

test('historical normalization reuses C++/JS CSV pipeline for CGM, delivered bolus, carbs and local DST times', async () => {
  const row = Array(54).fill('');
  row[1] = '2026/10/25'; row[2] = '03:30:00'; row[34] = '120';
  const csv = ['----;Device;Pump;serial;---',
    'Index;Date;Time;Bolus Volume Delivered (U);BWZ Carb Input (grams);Bolus Source',
    '1;2026/10/25;03:25:00;2,5;;MANUAL', '2;2026/10/25;03:20:00;;40;',
    '----;Sensor;---', 'columns', row.join(';')].join('\n');
  const parsed = await parseCsvText(csv);
  assert.deepEqual(parsed, parseCsv(csv));
  assert.equal(parsed[0].time, '03:30:00');
  assert.equal(parsed.find(e => e.kind === 'insulin').units, 2.5);
  assert.equal(parsed.find(e => e.kind === 'meal').carbs, 40);
});
