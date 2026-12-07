import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { browserOptions } from './carelink.mjs';
import { AnnotationStore } from './annotation-store.mjs';
import { AnnotationService } from './annotation-service.mjs';
import { detectGlycemicEvents } from '../src/glycemic.js';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';

test('simple editor approves visible labels, preserves edits across modes and blocks hidden unreviewed facts', async t => {
  const directory = await mkdtemp('/tmp/annotation-editor-ui-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new AnnotationStore(`${directory}/episodes.sqlite`);
  const service = new AnnotationService({ store });
  const entries = syntheticEntries();
  let opened = await service.open({ entries, event_id: detectGlycemicEvents(entries).events[0].event_id,
    patient_id: 'test-patient', source_dataset_id: 'test-dataset' });
  const html = `<!doctype html><html lang="ro"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Annotation editor test</title><div id="root"></div><script type="module">
    import React from 'react'; import { createRoot } from 'react-dom/client';
    import EpisodeAnnotation from '/src/EpisodeAnnotation.jsx'; import '/src/styles.css';
    createRoot(document.getElementById('root')).render(React.createElement('main', null,
      React.createElement(EpisodeAnnotation, { entries: [], eventId: 'synthetic', autoOpen: true,
        fixedIdentity: { patient_id: 'test-patient', source_dataset_id: 'test-dataset' } })));
    </script></html>`;
  const vite = await createServer({ configFile: false, root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'annotation-editor-test', configureServer(server) {
      server.middlewares.use('/annotation-editor-test', async (req, res) => {
        res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/annotation-editor-test', html));
      });
    } }] });
  t.after(() => vite.close()); await vite.listen();
  const browser = await chromium.launch(browserOptions({ headless: true })); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let submitted;
  let failNextSave = false;
  await page.route('**/api/**', async route => {
    const endpoint = new URL(route.request().url()).pathname;
    let result;
    if (endpoint === '/api/carelink/status') result = {};
    else if (endpoint === '/api/annotations/open') result = opened;
    else if (endpoint === '/api/annotations/save') {
      if (failNextSave) { failNextSave = false; return route.fulfill({ status: 400, json: { error: 'Salvarea de test a eșuat. Reîncearcă.' } }); }
      submitted = route.request().postDataJSON();
      result = await service.save(submitted); opened = result;
    } else if (endpoint === '/api/annotations/model-suggestions') result = { available: true, run_id: 'run-test', train_episodes: 5, suggestions: [
      { label: 'TRANSIENT_HYPO', probability: 0.7, threshold: 0.4, suggested: true },
      { label: 'PROLONGED_HYPO', probability: 0.2, threshold: 0.5, suggested: false }] };
    else if (endpoint === '/api/annotations/get') result = await service.envelope(await store.get(opened.document.episode_id));
    else throw new Error(`Unexpected API request: ${endpoint}`);
    await route.fulfill({ json: result });
  });
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/annotation-editor-test`;
  await page.goto(url);
  const approve = page.getByRole('button', { name: 'Aprobă episodul', exact: true });
  await approve.waitFor();
  assert.equal(await approve.isDisabled(), true);
  // The simple form hides fact-review checkboxes; the only checkbox is the AI explanation mode.
  assert.equal(await page.locator('form').getByRole('checkbox').count(), 0);
  const explanation = page.getByRole('region', { name: 'Explicația AI a episodului' });
  assert.equal(await explanation.getByRole('checkbox').isChecked(), false);
  assert.equal(await explanation.getByRole('button', { name: 'Explică episodul' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Propune adnotarea cu AI local' }).count(), 0);
  // Approve/reject review of classifier suggestions.
  await page.getByRole('region', { name: 'Sugestiile modelului' }).screenshot({ path: '/tmp/annotation-editor-suggestions.png' });
  await page.getByRole('button', { name: 'Respinge Glicemie scăzută prelungită', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Acceptă Glicemie scăzută prelungită', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Acceptă propunerile și aprobă', exact: true }).click();
  await page.getByText('Episod aprobat cu etichetele acceptate.', { exact: true }).waitFor();
  assert.deepEqual(submitted.annotations.map(row => [row.label, row.source, row.reviewed, row.certainty]),
    [['TRANSIENT_HYPO', 'MACHINE_INFERRED', true, 'UNCERTAIN']]);
  assert.match(submitted.annotations[0].description, /run-test/);
  assert.equal(submitted.status, 'reviewed');
  await page.getByRole('button', { name: 'Elimină Hipo tranzitoriu', exact: true }).click();
  await page.getByLabel('Explicație', { exact: true }).fill('Explicație sintetică de test.');
  await page.getByLabel('Etichete', { exact: true }).selectOption('TRANSIENT_HYPER');
  await page.getByLabel('Etichete', { exact: true }).selectOption('UNKNOWN_CONTEXT');
  await page.getByRole('button', { name: 'Elimină Nu cunosc contextul', exact: true }).click();
  await page.getByRole('button', { name: 'Editor avansat', exact: true }).click();
  await page.getByText('Adnotare manuală și relatarea mea', { exact: true }).click();
  assert.equal(await page.locator('.annotation-manual .annotation-text textarea').inputValue(), 'Explicație sintetică de test.');
  await page.getByRole('button', { name: 'Revenire la adnotarea simplă', exact: true }).click();
  assert.equal(await page.getByLabel('Explicație', { exact: true }).inputValue(), 'Explicație sintetică de test.');
  await page.screenshot({ path: '/tmp/annotation-editor-desktop.png', fullPage: true });
  failNextSave = true;
  await approve.click();
  await page.getByRole('status').filter({ hasText: 'Salvarea de test a eșuat' }).waitFor();
  assert.equal(await page.getByLabel('Explicație', { exact: true }).inputValue(), 'Explicație sintetică de test.');
  await approve.click();
  await page.getByText('Episod aprobat și salvat.', { exact: true }).waitFor();
  assert.equal(submitted.reviewed_explanation_text, submitted.explanation);
  assert.deepEqual(submitted.annotations.map(row => [row.label, row.reviewed]), [['TRANSIENT_HYPER', true]]);
  let saved = await store.get(opened.document.episode_id);
  assert.equal(saved.annotation_status, 'reviewed');
  assert.equal(saved.user_explanation.text, 'Explicație sintetică de test.');
  await page.getByLabel('Explicație', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Salvează ciorna', exact: true }).click();
  await page.getByText('Ciornă salvată.', { exact: true }).waitFor();
  assert.equal((await store.get(opened.document.episode_id)).annotation_status, 'draft');
  await approve.click();
  await page.getByText('Episod aprobat și salvat.', { exact: true }).waitFor();
  assert.equal((await store.get(opened.document.episode_id)).user_explanation.text, '');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('body').evaluate(el => el.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: '/tmp/annotation-editor-mobile.png', fullPage: true });

  saved = await store.get(opened.document.episode_id);
  opened = await service.save({ episode_id: saved.episode_id, revision: saved.revision, explanation: 'Relatare sintetică.', language: 'ro',
    annotations: saved.annotations, reported_facts: [{ text: 'Relatare', quote: 'Relatare', source: 'USER_REPORTED', reviewed: false }], status: 'draft' });
  await page.reload();
  await page.getByText('Ai fapte de verificat.', { exact: false }).waitFor();
  assert.equal(await approve.isDisabled(), true);
  assert.deepEqual(errors, []);
});
