import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { AnnotationStore } from './annotation-store.mjs';
import { AnnotationService } from './annotation-service.mjs';
import { OllamaProvider } from './glycemic-ai.mjs';
import { selectAnnotationExamples } from './annotation-examples.mjs';
import { suggestAnnotations } from './annotation-llm.mjs';
import { newAnnotation, ANNOTATION_TAXONOMY_VERSION } from '../src/annotation-schema.js';
import { detectGlycemicEvents } from '../src/glycemic.js';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';

class TestProvider extends OllamaProvider {
  constructor() { super({ model: 'test-local' }); }
  async structuredCompletion(input) {
    this.input = input;
    return this.output || { annotations: [{ ...newAnnotation('UNKNOWN_CONTEXT'), source: 'MACHINE_INFERRED', certainty: 'UNREVIEWED' }],
      reported_facts: [], rationale: 'Context necunoscut; înregistrările nu confirmă cauza.' };
  }
}
async function fixture(t) {
  const dir = await mkdtemp('/tmp/ted-annotation-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new AnnotationStore(`${dir}/episodes.sqlite`), provider = new TestProvider();
  const service = new AnnotationService({ store, provider });
  const entries = syntheticEntries();
  const opened = await service.open({ entries, event_id: detectGlycemicEvents(entries).events[0].event_id, patient_id: 'test-patient', source_dataset_id: 'test-dataset' });
  return { service, store, provider, doc: opened.document };
}
const request = (d, batch, extras = {}) => ({ episode_id: d.episode_id, revision: d.revision,
  suggestion_id: batch.suggestion_id, decision: 'approved', confirm_review: true,
  annotations: batch.annotations, reported_facts: batch.reported_facts, rationale: batch.rationale, ...extras });

test('suggestion without narrative stays draft; explicit edited approval persists separate AI provenance and exports', async t => {
  const { service, store, doc } = await fixture(t);
  const suggested = (await service.suggest({ episode_id: doc.episode_id, revision: doc.revision })).document;
  const batch = suggested.suggestions[0];
  assert.equal(suggested.annotation_status, 'draft');
  assert.deepEqual(suggested.annotations, []);
  let files = (await service.export()).files;
  assert.equal(files.find(f => f.name === 'annotations.csv').content.trim().split('\n').length, 1);
  await assert.rejects(service.reviewSuggestion(request(suggested, batch, { confirm_review: false })), /Confirmă/);
  const approved = (await service.reviewSuggestion(request(suggested, batch, { rationale: 'Justificare corectată de revizor.' }))).document;
  assert.equal(approved.user_explanation.text, '');
  assert.equal(approved.original_user_explanation, null);
  assert.equal(approved.ai_justification.original_text, batch.rationale);
  assert.equal(approved.ai_justification.edited_by_user, true);
  assert.equal(approved.annotations[0].source, 'MACHINE_INFERRED');
  assert.equal(approved.annotations[0].reviewed, true);
  assert.equal(approved.annotations[0].certainty, 'UNCERTAIN');
  assert.equal((await store.get(doc.episode_id)).ai_justification.text, 'Justificare corectată de revizor.');
  files = (await service.export()).files;
  assert.equal(files.find(f => f.name === 'annotations.csv').content.trim().split('\n').length, 2);
  const json = JSON.parse(files.find(f => f.name === 'episodes.jsonl').content.trim());
  assert.equal(json.training_labels.length, 1);
  assert.equal(json.suggestions[0].annotations[0].reviewed, false);
  assert.equal(json.suggestion_reviews[0].decision, 'approved');
  await assert.rejects(service.reviewSuggestion(request(suggested, batch)), /Revizie/);
  await assert.rejects(service.reviewSuggestion(request(approved, batch)), /disponibilă/);
});

test('rejection preserves manual draft and narrative, removes item from pending queue', async t => {
  const { service, doc } = await fixture(t);
  const draft = (await service.save({ episode_id: doc.episode_id, revision: doc.revision, explanation: 'Relatare de test.', language: 'ro',
    annotations: [newAnnotation('INSUFFICIENT_DATA')], reported_facts: [], status: 'draft' })).document;
  const suggested = (await service.suggest({ episode_id: doc.episode_id, revision: draft.revision })).document;
  assert.equal((await service.list()).episodes[0].pending_suggestions, 1);
  const rejected = (await service.reviewSuggestion(request(suggested, suggested.suggestions[0], { decision: 'rejected' }))).document;
  assert.deepEqual(rejected.annotations, draft.annotations);
  assert.equal(rejected.user_explanation.text, 'Relatare de test.');
  assert.equal(rejected.original_user_explanation.text, 'Relatare de test.');
  assert.equal(rejected.annotation_status, 'draft');
  assert.equal((await service.list()).episodes[0].pending_suggestions, 0);
});

test('approval rejects stale explanation, invalid evidence and changed context', async t => {
  const { service, store, doc } = await fixture(t);
  let d = (await service.suggest({ episode_id: doc.episode_id, revision: doc.revision })).document;
  const batch = d.suggestions[0];
  await assert.rejects(service.reviewSuggestion(request(d, batch, { annotations: [{ ...batch.annotations[0], evidence_references: ['invented'] }] })), /inexistentă/);
  d = (await service.save({ episode_id: d.episode_id, revision: d.revision, explanation: 'Relatare schimbată', language: 'ro', annotations: [], reported_facts: [], status: 'draft' })).document;
  await assert.rejects(service.reviewSuggestion(request(d, batch)), /Relatarea/);
  d = (await service.suggest({ episode_id: d.episode_id, revision: d.revision })).document;
  d = await store.save({ ...d, revision: d.revision + 1, linkage_status: 'needs_review' }, d.revision);
  await assert.rejects(service.reviewSuggestion(request(d, d.suggestions.at(-1))), /contextul/);
});

test('retrieval excludes self, overlap, drafts, changed contexts and evaluation patients', async t => {
  const { doc } = await fixture(t);
  const make = (id, extra = {}) => ({ ...structuredClone(doc), episode_id: id, context_hash: id, patient_id: id,
    annotation_status: 'reviewed', annotations: [{ ...newAnnotation(), reviewed: true }], ...extra });
  const other = make('other');
  const candidates = [doc, other, make('draft', { annotation_status: 'draft' }), make('changed', { linkage_status: 'needs_review' }),
    make('overlap', { patient_id: doc.patient_id }), make('held-out')];
  assert.deepEqual(selectAnnotationExamples(doc, candidates, { excludePatients: ['held-out'] }).map(x => x.document.episode_id), ['other']);
});

test('unsupported reported context and invented facts are rejected for an empty narrative', async t => {
  const { doc, provider } = await fixture(t);
  provider.output = { annotations: [{ ...newAnnotation('EXERCISE_REPORTED'), source: 'MACHINE_INFERRED', certainty: 'UNREVIEWED' }], reported_facts: [], rationale: 'Sport.' };
  await assert.rejects(suggestAnnotations(provider, doc), /context neraportat/);
  provider.output.annotations = [{ ...newAnnotation(), source: 'MACHINE_INFERRED', certainty: 'UNREVIEWED' }];
  provider.output.reported_facts = [{ text: 'Sport', quote: 'Sport', source: 'USER_REPORTED', reviewed: false }];
  await assert.rejects(suggestAnnotations(provider, doc), /citatul/);
});

test('approved examples reach local prompt, never target labels or IDs as transferable evidence', async t => {
  const { doc, provider } = await fixture(t);
  const example = { ...structuredClone(doc), episode_id: 'example', context_hash: 'example', patient_id: 'other', annotation_status: 'reviewed',
    annotations: [{ ...newAnnotation(), reviewed: true }], user_explanation: { text: 'Exemplu aprobat', language: 'ro' } };
  const result = await suggestAnnotations(provider, doc, [example]);
  assert.equal(provider.input.input.approved_examples.length, 1);
  assert.equal(provider.input.input.approved_examples[0].explanation, 'Exemplu aprobat');
  assert.deepEqual(result.example_references.map(x => x.episode_id), ['example']);
  assert.equal(result.annotations[0].reviewed, false);
});

test('transient patterns can be proposed without a narrative only for the matching episode type', async t => {
  const { doc, provider } = await fixture(t);
  for (const [type, label, other] of [
    ['HYPO', 'TRANSIENT_HYPO', 'TRANSIENT_HYPER'],
    ['HYPER', 'TRANSIENT_HYPER', 'TRANSIENT_HYPO'],
  ]) {
    const document = { ...doc, episode_type: type, user_explanation: { ...doc.user_explanation, text: '' } };
    provider.output = { annotations: [{ ...newAnnotation(label), source: 'MACHINE_INFERRED', certainty: 'UNREVIEWED' }],
      reported_facts: [], rationale: 'Tipar tranzitoriu observat.' };
    const suggestion = await suggestAnnotations(provider, document);
    assert.equal(suggestion.annotations[0].label, label);
    const allowed = provider.input.schema.properties.annotations.items.properties.label.enum;
    assert.ok(allowed.includes(label));
    assert.ok(!allowed.includes(other));
    provider.output.annotations[0] = { ...newAnnotation(other), source: 'MACHINE_INFERRED', certainty: 'UNREVIEWED' };
    await assert.rejects(suggestAnnotations(provider, document), /context neraportat/);
  }
});

test('compact proposals constrain evidence aliases and restore provenance without trusting fabricated references', async t => {
  const { doc, provider } = await fixture(t);
  provider.output = { annotations: [{ label: 'UNKNOWN_CONTEXT', evidence_references: ['e0'] }],
    reported_facts: [], rationale: 'Context necunoscut.' };
  const result = await suggestAnnotations(provider, doc);
  const input = provider.input;
  const aliases = input.input.context.observations.map(row => row.id);
  assert.deepEqual(input.schema.properties.annotations.items.properties.evidence_references.items.enum, aliases);
  assert.deepEqual(Object.keys(input.schema.properties.annotations.items.properties).sort(), ['evidence_references', 'label']);
  assert.equal(result.annotations[0].category, 'UNCERTAINTY');
  assert.equal(result.annotations[0].source, 'MACHINE_INFERRED');
  assert.equal(result.annotations[0].reviewed, false);
  assert.equal(result.annotations[0].certainty, 'UNREVIEWED');
  assert.ok(doc.context.observations.some(o => o.id === result.annotations[0].evidence_references[0]));
  for (const id of ['e99999', 'e01', result.annotations[0].evidence_references[0], 0]) {
    provider.output.annotations[0].evidence_references = [id];
    await assert.rejects(suggestAnnotations(provider, doc), /Referință AI necunoscută/);
  }
  provider.output.annotations[0].evidence_references = [];
  provider.output.annotations[0].reviewed = true;
  provider.output.annotations[0].certainty = 'UNCERTAIN';
  await assert.rejects(suggestAnnotations(provider, doc), /modelul nu poate confirma/);
});

test('compact reported facts retain exact-quote validation and never become reviewed automatically', async t => {
  const { doc, provider } = await fixture(t);
  const document = { ...doc, user_explanation: { text: 'Am mers pe jos.', language: 'ro' } };
  provider.output = { annotations: [{ label: 'EXERCISE_REPORTED', evidence_references: [] }],
    reported_facts: [{ text: 'Mers pe jos', quote: 'Am mers pe jos.' }], rationale: 'Activitate relatată.' };
  const result = await suggestAnnotations(provider, document);
  assert.deepEqual(result.reported_facts, [{ text: 'Mers pe jos', quote: 'Am mers pe jos.', source: 'USER_REPORTED', reviewed: false }]);
  provider.output.reported_facts[0].quote = 'Am alergat.';
  await assert.rejects(suggestAnnotations(provider, document), /citatul/);
});

test('without a narrative the proposal selects one curve label; missing treatment logs do not block a transient label', async t => {
  const { doc, provider } = await fixture(t);
  const document = structuredClone(doc);
  document.user_explanation.text = '';
  document.context.observations = document.context.observations.filter(o => o.kind === 'cgm');
  document.context.data_availability.recorded_carbs = false;
  document.context.data_availability.recorded_boluses = false;
  provider.output = { annotations: [{ label: 'TRANSIENT_HYPER', evidence_references: ['e0'] }], reported_facts: [], rationale: 'Creștere temporară cu revenire observată.' };
  const result = await suggestAnnotations(provider, document);
  assert.deepEqual(result.annotations.map(a => a.label), ['TRANSIENT_HYPER']);
  assert.equal(provider.input.input.context.episode.recovery_observed, true);
  assert.equal(provider.input.input.context.episode.recovery_glucose, 110);
  assert.equal(provider.input.input.response_language, 'ro');
  provider.output.annotations.push({ label: 'INSUFFICIENT_DATA', evidence_references: [] });
  await assert.rejects(suggestAnnotations(provider, document), /prea multe etichete/);
});

test('residual insulin hypothesis can be manually approved, reopened and exported with its provenance', async t => {
  const { service, store } = await fixture(t);
  const entries = syntheticEntries().filter(row => !row.kind).map(row => ({ ...row, bg: row.bg > 180 ? 55 : row.bg }));
  const event = detectGlycemicEvents(entries).events.find(event => event.type === 'HYPO');
  const opened = await service.open({ entries, event_id: event.event_id, patient_id: 'hypo-test', source_dataset_id: 'test-dataset' });
  const doc = opened.document;
  const annotation = { ...newAnnotation('SUSPECTED_RESIDUAL_INSULIN_HYPO'), reviewed: true, certainty: 'UNCERTAIN', causal_status: 'POSSIBLE_CONTRIBUTOR' };
  const explanation = 'Posibil efect rezidual al insulinei; ipoteză de revizuit.';
  const saved = (await service.save({ episode_id: doc.episode_id, revision: doc.revision, explanation,
    reviewed_explanation_text: explanation, language: 'ro', annotations: [annotation], reported_facts: [], status: 'reviewed' })).document;
  assert.equal(saved.taxonomy_version, ANNOTATION_TAXONOMY_VERSION);
  assert.equal(saved.annotations[0].category, 'INSULIN_CONTEXT');
  assert.equal((await store.get(doc.episode_id)).annotations[0].causal_status, 'POSSIBLE_CONTRIBUTOR');
  const files = (await service.export()).files;
  assert.match(files.find(file => file.name === 'annotations.csv').content, /SUSPECTED_RESIDUAL_INSULIN_HYPO/);
  assert.equal(saved.annotations[0].source, 'USER_REPORTED');
});
