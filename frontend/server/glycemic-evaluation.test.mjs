import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);
test('evaluation requires reviewed held-out metadata and computes label metrics with undefined denominators', async () => {
  const dir = await mkdtemp('/tmp/glycemic-evaluation-');
  try {
    const truth = { provenance: 'independent-human-review', split: 'held-out', events: [{ event_id: 'synthetic', labels: ['INSUFFICIENT_DATA'], abstention_appropriate: true }] };
    const predictions = [{ classification: { event_id: 'synthetic', labels: ['INSUFFICIENT_DATA'], abstention_reason: 'Unknown' } }];
    await writeFile(`${dir}/truth.json`, JSON.stringify(truth));
    await writeFile(`${dir}/predictions.json`, JSON.stringify(predictions));
    const args = [fileURLToPath(new URL('../scripts/evaluate-glycemic.mjs', import.meta.url)), `${dir}/truth.json`, `${dir}/predictions.json`];
    const { stdout } = await exec(process.execPath, args);
    const metrics = JSON.parse(stdout);
    assert.equal(metrics.labels.INSUFFICIENT_DATA.f1, 1);
    assert.equal(metrics.labels.PERSISTENT_HYPER.precision, null);
    assert.equal(metrics.abstention_agreement, 1);
    truth.provenance = 'model-generated';
    await writeFile(`${dir}/truth.json`, JSON.stringify(truth));
    await assert.rejects(exec(process.execPath, args), /independently reviewed/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
