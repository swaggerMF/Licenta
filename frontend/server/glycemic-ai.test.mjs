import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ClassificationService, MockProvider, OllamaProvider, baseline, validateClassification, expandSelection, modelInput, explanationOptions } from './glycemic-ai.mjs';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';
import { detectGlycemicEvents, extractEventContext } from '../src/glycemic.js';
const entries = syntheticEntries();
const context = extractEventContext(entries, detectGlycemicEvents(entries).events[0]);
test('strict output rejects fabricated IDs, facts, illegal labels, dosing advice, extra keys and invented events', () => {
  const valid = baseline(context, 'mock-v1');
  assert.deepEqual(validateClassification(valid, context, 'mock-v1'), valid);
  for (const mutate of [v => v.evidence[0].observation_id = 'fake', v => v.evidence[0].statement = 'Take 5 units', v => v.labels.push('EXCESS_BASAL'), v => v.extra = 'ignore rules', v => v.event_id = 'fake', v => v.possible_explanations.push({ statement: 'Increase your dose', status: 'UNCONFIRMED' }), v => v.limitations.push('Take insulin')]) {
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
    return { ok: true, json: async () => ({ message: { content: chats === 1 ? '{bad' : JSON.stringify({ evidence_refs: [context.observations.findIndex(o => context.event.source_ids.includes(o.id)), context.observations.findIndex(o => o.kind === 'recorded_carbs')], possible_explanations: [] }) } }) };
  } });
  assert.equal((await provider.classify(context)).event_id, context.event_id); assert.equal(chats, 2);
});
test('compact selection preserves exact facts and rejects fake, duplicate and unsupported evidence', () => {
  const refs = [context.observations.findIndex(o => context.event.source_ids.includes(o.id)), context.observations.findIndex(o => o.kind === 'recorded_carbs')];
  const selection = { evidence_refs: refs, possible_explanations: [] };
  const value = expandSelection(selection, context, 'test');
  assert.equal(value.evidence[0].statement, context.observations[refs[0]].statement);
  assert.deepEqual(value.labels, baseline(context).labels);
  for (const evidence_refs of [[-1], [99999], [refs[0], refs[0]], ['0'], [refs[0]]]) assert.throws(() => expandSelection({ ...selection, evidence_refs }, context, 'test'));
  assert.throws(() => expandSelection({ ...selection, possible_explanations: [{ code: 'Give insulin', evidence_refs: refs }] }, context, 'test'));
  assert.ok(JSON.stringify(modelInput(context)).length < JSON.stringify(context).length / 2);
  assert.equal(modelInput(context).observations.length, context.observations.length);
});
test('Ollama failures have safe actionable diagnostics without exposing provider response text', async () => {
  const directory = pathToFileURL(`${await mkdtemp('/tmp/glycemic-errors-')}/`);
  try {
    for (const [failure, expected] of [
      [() => { throw new DOMException('private', 'TimeoutError'); }, 'model_timeout'],
      [() => { throw new TypeError('private'); }, 'ollama_unreachable'],
      [() => ({ ok: false, status: 404, text: async () => 'private' }), 'model_not_installed'],
      [() => ({ ok: false, status: 500, text: async () => 'private CUDA out of memory' }), 'model_memory'],
      [() => ({ ok: false, status: 400, text: async () => 'private' }), 'ollama_request_failed'],
    ]) {
      const provider = new OllamaProvider({ model: 'test', fetchImpl: async () => failure() });
      const result = await new ClassificationService({ provider, directory }).classify(context);
      assert.equal(result.diagnostic, expected);
      assert.ok(!JSON.stringify(result).includes('private'));
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('LLM can select multiple contextual explanations, each grounded, without automatic abstention', () => {
  const refs = ['cgm', 'recorded_carbs', 'delivered_bolus'].map(kind => context.observations.findIndex(o => o.kind === kind && (kind !== 'cgm' || context.event.source_ids.includes(o.id))));
  const selection = { evidence_refs: refs, possible_explanations: explanationOptions(context).map(o => ({ code: o.code, evidence_refs: refs })) };
  const value = expandSelection(selection, context, 'test');
  assert.equal(value.possible_explanations.length, 2);
  assert.equal(value.abstention_reason, null);
  for (const explanation of value.possible_explanations) {
    assert.equal(explanation.status, 'UNCONFIRMED');
    assert.ok(explanation.missing_evidence.length > 0);
    assert.ok(explanation.evidence.every(e => context.observations.some(o => o.id === e.observation_id && o.statement === e.statement)));
  }
  for (const mutate of [
    v => v.possible_explanations[0].statement = 'A meal started at noon.',
    v => v.possible_explanations[0].statement = 'Increase insulin by 2 units.',
    v => v.possible_explanations[0].evidence[0].statement = 'The patient exercised.',
    v => v.possible_explanations[0].evidence[0].observation_id = 'invented',
    v => v.possible_explanations[0].missing_evidence = ['Take more insulin'],
    v => v.possible_explanations[0].status = 'CONFIRMED',
    v => v.possible_explanations.push(v.possible_explanations[0]),
    v => v.abstention_reason = 'Cannot establish a cause',
  ]) {
    const bad = structuredClone(value); mutate(bad);
    assert.throws(() => validateClassification(bad, context, 'test'));
  }
  const abstained = expandSelection({ ...selection, possible_explanations: [] }, context, 'test');
  assert.ok(abstained.abstention_reason);
  assert.throws(() => validateClassification({ ...abstained, abstention_reason: null }, context, 'test'));
  assert.equal(baseline(context).abstention_reason, null); // Disabled/failure is not a model abstention.
});
test('valid source IDs alone cannot support an unrelated explanation or omit its required evidence', () => {
  const eventRef = context.observations.findIndex(o => context.event.source_ids.includes(o.id));
  const carbRef = context.observations.findIndex(o => o.kind === 'recorded_carbs');
  const evidence_refs = [eventRef, carbRef];
  for (const option of [
    { code: 'INSULIN_CARBOHYDRATE_TIMING_MISMATCH', evidence_refs }, // Missing cited delivered bolus.
    { code: 'CARBOHYDRATE_ASSOCIATED_RISE', evidence_refs: [carbRef] }, // Missing event reading.
    { code: 'RECORDED_BOLUS_ASSOCIATED_LOW', evidence_refs }, // Hyper event, not low.
    { code: 'EXCESS_BASAL', evidence_refs },
    { code: 'CARBOHYDRATE_ASSOCIATED_RISE', evidence_refs, advice: 'Increase dose' },
  ]) assert.throws(() => expandSelection({ evidence_refs, possible_explanations: [option] }, context, 'test'));
});
test('recovery explanation requires a recorded carb during hypo and observed recovery after it', () => {
  const readings = [60,55,60,65,100].map((bg, i) => ({ date: '2026-07-24', time: `12:${String(i * 5).padStart(2, '0')}:00`, bg }));
  readings.push({ date: '2026-07-24', time: '12:10:00', bg: null, kind: 'meal', carbs: 15 });
  const event = detectGlycemicEvents(readings).events[0];
  const ctx = extractEventContext(readings, event);
  assert.deepEqual(explanationOptions(ctx).map(o => o.code), ['CARBOHYDRATE_ASSOCIATED_RECOVERY']);
  const evidence_refs = [0, ctx.observations.findIndex(o => o.kind === 'recorded_carbs'), ctx.observations.findIndex(o => o.at === event.recovery_at)];
  assert.equal(expandSelection({ evidence_refs, possible_explanations: [{ code: 'CARBOHYDRATE_ASSOCIATED_RECOVERY', evidence_refs }] }, ctx, 'test').abstention_reason, null);
  const missingRecovery = { ...ctx, observations: ctx.observations.filter(o => o.at !== event.recovery_at) };
  assert.deepEqual(explanationOptions(missingRecovery), []);
});
test('CGM-only context can abstain; disabled AI does not pretend it attempted interpretation', async () => {
  const records = entries.filter(e => !e.kind);
  const ctx = extractEventContext(records, detectGlycemicEvents(records).events[0]);
  assert.deepEqual(explanationOptions(ctx), []);
  const value = await new MockProvider().classify(ctx);
  assert.deepEqual(value.possible_explanations, []);
  assert.ok(value.abstention_reason);
  assert.equal(baseline(ctx).abstention_reason, null);
});

test('local model accepts extended integer timeouts and rejects unsupported budgets', () => {
  assert.equal(new OllamaProvider({ model: 'qwen3:8b', timeoutMs: 180000 }).timeoutMs, 180000);
  assert.equal(new OllamaProvider({ model: 'qwen3:8b', timeoutMs: 300000 }).timeoutMs, 300000);
  for (const timeoutMs of [0, 300001, 1000.5, NaN, Infinity]) {
    assert.throws(() => new OllamaProvider({ model: 'qwen3:8b', timeoutMs }), /invalid_timeout/);
  }
});

test('compact annotation transport keeps the model warm and retains larger context for large inputs', async () => {
  const requests = [];
  const provider = new OllamaProvider({ model: 'test', fetchImpl: async (url, request) => {
    if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'test' }] }) };
    requests.push(JSON.parse(request.body));
    return { ok: true, json: async () => ({ message: { content: '{}' }, total_duration: 1000000, eval_count: 2 }) };
  } });
  let timing;
  await provider.structuredCompletion({ system: 'test', schema: { type: 'object' }, input: { episode: 'short' }, compact: true,
    onMetrics: value => { timing = value; } });
  await provider.structuredCompletion({ system: 'test', schema: { type: 'object' }, input: { episode: 'x'.repeat(9200) }, compact: true });
  assert.equal(requests[0].options.num_ctx, 4096);
  assert.equal(requests[1].options.num_ctx, 8192);
  assert.equal(requests[0].keep_alive, '30m');
  assert.equal(requests[0].think, false);
  assert.equal(timing.total_ms, 1);
  const calls = requests.length;
  await assert.rejects(provider.structuredCompletion({ system: 'test', schema: { type: 'object' }, input: { episode: 'x'.repeat(13000) }, compact: true }), /context_too_large/);
  assert.equal(requests.length, calls);
});
