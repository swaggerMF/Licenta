import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from './index.mjs';

test('local browsers recover missing and stale cookies without invalidating other clients', async t => {
  const connector = { status: () => ({ state: 'idle' }), disconnect: async () => {}, entries: [] };
  const app = createAppServer({ connector });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const first = await fetch(`${base}/api/carelink/status`);
  assert.equal(first.status, 200);
  const cookie = first.headers.get('set-cookie').split(';')[0];
  const browser = await fetch(`${base}/api/carelink/status`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(browser.status, 200);
  assert.equal(browser.headers.get('set-cookie').split(';')[0], cookie);
  const stale = await fetch(`${base}/api/carelink/status`, { headers: { Cookie: `carelink_session=${'0'.repeat(64)}`, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get('set-cookie').split(';')[0], cookie);
  assert.equal((await fetch(`${base}/api/carelink/entries`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/carelink/entries`)).status, 401);
  assert.equal((await fetch(`${base}/api/carelink/status`, { headers: { Cookie: 'carelink_session=malformed' } })).status, 401);
  const crossSite = await fetch(`${base}/api/carelink/status`, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 401);
  assert.equal(crossSite.headers.get('set-cookie'), null);
  assert.equal((await fetch(`${base}/api/carelink/status`, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(`${base}/api/carelink/disconnect`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{}' })).status, 401);
  assert.equal((await fetch(`${base}/api/carelink/disconnect`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' })).status, 403);
});
