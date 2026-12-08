import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { browserOptions } from './carelink.mjs';
import { createAppServer } from './index.mjs';
import { AnnotationService } from './annotation-service.mjs';
import { AnnotationStore } from './annotation-store.mjs';
import { ClassifierExperiments } from './classifier-experiments.mjs';
import { OllamaProvider } from '../src/glycemic-ai-core.js';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';

// Fake local Ollama: returns a fixed explanation and records what the app sent.
function fakeOllama(requests) {
  return new OllamaProvider({ model: 'gemma4:e4b', fetchImpl: async (url, options) => {
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'gemma4:e4b' }] }));
    const request = JSON.parse(options.body); requests.push(request);
    const advanced = Boolean(request.format.properties.doze_sugerate);
    const output = { de_ce: ['Glicemia urcă după masă [F1].'], recomandari: ['Discută momentul bolusului.'],
      ...(advanced ? { doze_sugerate: [{ ora_mesei: '11:30', bolus_unitati: 3, asteptare_inainte_de_masa_min: 15, calcul: '45 / 15 = 3 U' }] } : {}) };
    return new Response(JSON.stringify({ done_reason: 'stop', message: { content: JSON.stringify(output) } }));
  } });
}

test('personal CareLink episode: AI explanation only, no annotation, simple and advanced mode, mobile layout', async t => {
  const directory = await mkdtemp('/tmp/glycemic-ui-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests = [];
  const annotations = new AnnotationService({ store: new AnnotationStore(`${directory}/episodes.sqlite`), provider: fakeOllama(requests) });
  const experiments = new ClassifierExperiments(`${directory}/experiments`, `${directory}/missing-model.json`);
  const connector = { state: 'idle', status: () => ({ state: 'idle' }), disconnect: async () => {} };
  const app = createAppServer({ connector, annotations, experiments });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const testPort = Number(process.env.GLYCEMIC_TEST_PORT || 5173);
  const vite = await createViteServer({ configFile: false, root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', port: testPort, strictPort: true, proxy: { '/api': { target: `http://127.0.0.1:${app.server.address().port}`, changeOrigin: true } } } });
  await vite.listen(); t.after(() => vite.close());
  const browser = await chromium.launch(browserOptions({ headless: true })); t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/data.json', route => route.fulfill({ json: syntheticEntries() }));
  await page.goto(`http://127.0.0.1:${testPort}`);
  await page.getByRole('button', { name: 'Continuă cu datele încărcate' }).click();
  await page.locator('.episode-group').first().locator('summary').click();
  await page.locator('.episode-row').click();
  assert.ok(await page.getByText('Nivel 2', { exact: false }).isVisible());
  const dialog = page.locator('.episode-dialog');
  assert.equal(await dialog.getByText('Context retrospectiv').count(), 0);
  assert.equal(await dialog.getByText('Adnotează episodul').count(), 0);
  // Chart window: no calendar inputs; extended an hour at a time, then reset.
  assert.equal(await dialog.locator('input[type=datetime-local]').count(), 0);
  const range = dialog.getByRole('group', { name: 'Fereastra graficului' });
  const initial = await range.locator('span').innerText();
  await range.getByRole('button', { name: '+1 h după ›' }).click();
  await range.getByRole('button', { name: '‹ +1 h înainte' }).click();
  const extended = await range.locator('span').innerText();
  assert.notEqual(extended, initial);
  const hours = text => text.match(/\d{2}:\d{2}/g).map(t => Number(t.slice(0, 2)));
  assert.deepEqual([hours(extended)[0], hours(extended)[1]], [(hours(initial)[0] + 23) % 24, (hours(initial)[1] + 1) % 24]);
  await range.getByRole('button', { name: 'Resetează' }).click();
  assert.equal(await range.locator('span').innerText(), initial);

  const panel = dialog.getByRole('region', { name: 'Explicația AI a episodului' });
  await panel.getByRole('button', { name: 'Explică episodul' }).click();
  await panel.getByText('Glicemia urcă după masă.').waitFor();
  assert.ok(await panel.getByRole('heading', { name: 'Ce s-a întâmplat' }).isVisible());
  assert.equal(requests.length, 1);
  const sent = JSON.parse(requests[0].messages[1].content);
  assert.ok(sent.CRONOLOGIE.length > 2);
  assert.equal(sent.PARAMETRII_POMPEI, undefined);
  assert.equal(await panel.getByText('Doze propuse').count(), 0);
  assert.equal(await panel.getByText(/\bF\d/).count(), 0);

  page.once('dialog', confirm => confirm.accept());
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Explică episodul' }).click();
  await panel.getByText('Doze propuse').waitFor();
  assert.ok(JSON.parse(requests[1].messages[1].content).PARAMETRII_POMPEI);
  assert.ok(await panel.getByText('3 U', { exact: true }).isVisible());
  assert.equal(await panel.getByText('Calcul: 45 / 15 = 3 U').isVisible(), false); // calculation hidden under Detalii
  // Nothing about this episode was stored as an annotation.
  assert.deepEqual((await annotations.list()).episodes, []);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.deepEqual(errors, []);
});
