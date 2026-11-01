import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ClassificationService, MockProvider, OllamaProvider, baseline, validateClassification } from './glycemic-ai.mjs';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';
import { detectGlycemicEvents, extractEventContext } from '../src/glycemic.js';
const entries = syntheticEntries();
const context = extractEventContext(entries, detectGlycemicEvents(entries).events[0]);
test('strict output rejects fabricated IDs, facts, illegal labels, dosing advice, extra keys and invented events', () => {
  const valid = baseline(context, 'mock-v1');
  assert.deepEqual(validateClassification(valid, context, 'mock-v1'), valid);
  for (const mutate of [v => v.evidence[0].observation_id = 'fake', v => v.evidence[0].statement = 'Take 5 units', v => v.labels.push('EXCESS_BASAL'), v => v.extra = 'ignore rules', v => v.event_id = 'fake', v => v.hypotheses.push({ statement: 'Increase your dose', status: 'UNCONFIRMED' }), v => v.limitations.push('Take insulin')]) {
    const value = structuredClone(valid); mutate(value);
    assert.throws(() => validateClassification(value, context, 'mock-v1'));
  }
});
test('cache is auditable and sensitive to context; feedback is stored independently', async () => {
  const dir = await mkdtemp('/tmp/glycemic-test-');
  try {
    const provider = new MockProvider(); let calls = 0;
    provider.classify = async c => { calls++; return baseline(c, provider.modelId); };
    const service = new ClassificationService({ provider, directory: pathToFileURL(`${dir}/`) });
    const first = await service.classify(context), second = await service.classify(context);
    assert.equal(first.status, 'available'); assert.equal(second.cached, true); assert.equal(calls, 1);
    const changed = await service.classify({ ...context, missing_fields: [...context.missing_fields, 'extra'] });
    assert.notEqual(first.cache_key, changed.cache_key);
    const review = await service.review({ cache_key: first.cache_key, event_id: context.event_id, status: 'corrected', labels: ['INSUFFICIENT_DATA'], notes: 'synthetic review' });
    assert.equal((await readdir(`${dir}/reviews`)).length, 1);
    assert.equal(JSON.parse(await readFile(`${dir}/${first.cache_key}.json`)).classification.labels[0], 'POST_RECORDED_CARBS_HYPER');
    assert.equal(review.review_version, 'v1');
    await assert.rejects(service.review({ cache_key: '../bad' }));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('missing model and malformed/unsafe output preserve deterministic episode analysis', async () => {
  assert.equal((await new ClassificationService().classify(context)).status, 'disabled');
  for (const classify of [async () => { throw new Error('connection secret private data'); }, async () => 'bad json', async () => ({ event_id: 'fake' })]) {
    const result = await new ClassificationService({ provider: { modelId: 'fake', classify } }).classify(context);
    assert.equal(result.status, 'unavailable'); assert.equal(result.classification.event_id, context.event_id);
    assert.ok(!JSON.stringify(result).includes('secret'));
  }
});
test('Ollama is loopback only, verifies installed model and retries only malformed JSON once', async () => {
  assert.throws(() => new OllamaProvider({ model: 'local', endpoint: 'https://example.com' }));
  assert.throws(() => new OllamaProvider({ model: 'remote-cloud' }));
  let chats = 0;
  const provider = new OllamaProvider({ model: 'test', fetchImpl: async (url, request) => {
    if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'test' }] }) };
    chats++; const body = JSON.parse(request.body); assert.equal(body.options.temperature, 0); assert.equal(body.stream, false);
    return { ok: true, json: async () => ({ message: { content: chats === 1 ? '{bad' : JSON.stringify(baseline(context, 'test')) } }) };
  } });
  assert.equal((await provider.classify(context)).event_id, context.event_id); assert.equal(chats, 2);
});
