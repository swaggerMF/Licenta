import test from 'node:test';
import assert from 'node:assert/strict';
import { OllamaProvider } from './glycemic-ai-core.js';
import { explainEpisode, explanationLabels, explanationExamples, insulinParameters, checkExplanation, explanationInput, ephemeralDocument, withoutFactIds, explanationDiagnosis, signalLink } from './episode-explanation.js';
import { labelEvidence, scoreEpisode } from './classifier-model.js';
import { evidenceText } from './classifier-evidence.js';

const stamp = min => new Date(Date.UTC(2000, 0, 1, 12, 0) + min * 60000).toISOString().slice(0, 19);
function doc(id, { patient = 'p1', labels = ['BOLUS_AFTER_MEAL'], reviewed = true, text = 'bolus dat după masă, problema e timpul de așteptare', shift = 0 } = {}) {
  const values = Array.from({ length: 73 }, (_, i) => { const min = -160 + i * 5; return [min, min <= -20 ? 110 : min <= 60 ? 110 + (min + 20) * 2 : Math.max(100, 270 - (min - 60))]; });
  const at = min => stamp(min + shift);
  return {
    episode_id: id, patient_id: patient, episode_type: 'HYPER', annotation_status: reviewed ? 'reviewed' : 'draft', linkage_status: 'current',
    context_hash: id, revision: 1, user_explanation: { text, language: 'ro' },
    annotations: labels.map(label => ({ label, source: 'USER_REPORTED', reviewed })),
    context: {
      event: { type: 'HYPER', start_at: at(0), end_at: at(120), duration_minutes: 120, max_glucose: 270, min_glucose: 182, source_ids: [] },
      window: { start_at: at(-240), end_at: at(300) }, data_availability: { cgm: true },
      observations: [...values.map(([min, value]) => ({ id: `cgm:${min}`, kind: 'cgm', at: at(min), value, unit: 'mg/dL' })),
        { id: 'b1', kind: 'delivered_bolus', at: at(-10), value: 5, unit: 'U' },
        { id: 'c1', kind: 'recorded_carbs_raw', at: at(-10), value: 50, unit: 'source-unit-unknown',
          source_record: { raw: { InsulinCarbRatio: '10.00', InsulinSensitivity: '2.22', BgTargetLow: '5.55', BgTargetHigh: '6.11', InsulinOnBoard: '.00' } } }],
    },
  };
}
const reply = output => new OllamaProvider({ model: 'gemma4:e4b', fetchImpl: async (url, options) => {
  if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'gemma4:e4b' }] }));
  reply.request = JSON.parse(options.body);
  return new Response(JSON.stringify({ done_reason: 'stop', message: { content: JSON.stringify(output) } }));
} });

test('labels: reviewed human labels, then draft, then classifier proposals', () => {
  assert.deepEqual(explanationLabels(doc('a')), { source: 'CONFIRMED', labels: ['BOLUS_AFTER_MEAL'] });
  assert.equal(explanationLabels(doc('a', { reviewed: false })).source, 'DRAFT');
  assert.deepEqual(explanationLabels(doc('a', { labels: [] }), ['TRANSIENT_HYPER']), { source: 'CLASSIFIER', labels: ['TRANSIENT_HYPER'] });
});

test('examples: only explained episodes, same patient first, target excluded', () => {
  const target = doc('t');
  const others = [doc('x1', { patient: 'p2', shift: 10000 }), doc('x2', { shift: 20000 }), doc('x3', { text: '', shift: 30000 }), target];
  const examples = explanationExamples(target, others);
  assert.deepEqual(examples.map(e => e.episode_id), ['x2', 'x1']);
  assert.equal(examples[0].same_patient, true);
  assert.match(examples[0].explicatia_utilizatorului, /timpul de așteptare/);
  assert.match(examples[0].mese[0], /^09:10 masă 50 g \+ bolus 5 U \(1 U la 10 g\)/);
});

test('advanced parameters: ratio used and REPLACE-BG wizard settings converted from mmol/L', () => {
  assert.deepEqual(insulinParameters(doc('a')), [{ ora_masa: '11:50', carbohidrati_g: 50, bolus_u: 5, raport_folosit_g_per_u: 10,
    raport_setat_g_per_u: 10, sensibilitate_mg_dl_per_u: 40, tinta_mg_dl: '100–110', insulina_activa_u: null }]);
});

test('checks flag invented numbers, hypo called normal, wrong severe-hyper zone and doses against the formula', () => {
  const prepared = explanationInput(doc('a'), [], { advanced: true });
  const result = { de_ce: ['Urcă la 999 mg/dL.', 'Glicemia de 58 este normală.', 'Hiperglicemie severă: 206 mg/dL la 13:41.'], recomandari: [],
    doze_sugerate: [{ ora_mesei: '11:50', bolus_unitati: 9, asteptare_inainte_de_masa_min: 15, calcul: '50/10=5' }] };
  const warnings = checkExplanation(result, { ...prepared, advanced: false });
  assert.ok(warnings.some(w => w.includes('999')));
  assert.ok(warnings.some(w => w.includes('sub 70')));
  assert.ok(warnings.some(w => w.includes('peste 250')));
  assert.ok(checkExplanation(result, { ...prepared, advanced: true }).some(w => w.includes('formula') && w.includes('5 U')));
});

test('explainEpisode: code writes the chronology, the model only "why" and recommendations', async () => {
  const output = { de_ce: ['Bolusul a fost dat după începutul mesei [F1]: la 11:50 glicemia era 110.'], recomandari: ['Dă bolusul înainte de masă.'] };
  const provider = reply(output);
  const explained = await explainEpisode(provider, doc('t'), [doc('x2', { shift: 20000 })]);
  const sent = JSON.parse(reply.request.messages[1].content);
  assert.match(sent.EPISODUL, /^hiperglicemie 12:00–14:00 \(120 min\), maxim 270/);
  assert.ok(sent.CRONOLOGIE.some(line => line.startsWith('11:50: masă 50 g + bolus 5 U')));
  assert.match(sent.MESE[0], /^11:50 masă 50 g \+ bolus 5 U \(1 U la 10 g\): glicemia 130, în creștere \(\+20 în 30 min\); urcă până la 270 la 13:00 \(după 70 min\); după 3 h: 160/);
  assert.equal(sent.DIAGNOSTIC.sursa, 'etichete confirmate de utilizator');
  assert.match(sent.DIAGNOSTIC.cauze[0].cauza, /^Bolusul a fost dat prea târziu/);
  assert.equal(explained.diagnosis[0].label, 'BOLUS_AFTER_MEAL');
  assert.equal(sent.EXEMPLE.length, 1);
  assert.equal(sent.PARAMETRII_POMPEI, undefined);
  assert.equal(reply.request.options.num_ctx, 8192);
  assert.deepEqual(Object.keys(reply.request.format.properties), ['de_ce', 'recomandari']);
  assert.deepEqual(explained.warnings, []);
  assert.deepEqual(explained.result.de_ce, ['Bolusul a fost dat după începutul mesei: la 11:50 glicemia era 110.']);
  assert.ok(explained.story.some(row => row.treatment && row.at === '11:50'));
  await explainEpisode(provider, doc('t'), [], { advanced: true });
  assert.ok(reply.request.format.properties.doze_sugerate);
  assert.match(reply.request.messages[0].content, /Mod avansat/);
  assert.ok(JSON.parse(reply.request.messages[1].content).PARAMETRII_POMPEI);
  await assert.rejects(() => explainEpisode(null, doc('t'), []), /Ollama local nu este activ/);
});

test('personal CareLink episode: ephemeral document uses the stored personal pseudonym, has no labels', () => {
  const stored = { ...doc('s'), source_dataset_id: 'carelink_personal', patient_id: 'a' };
  const ephemeral = ephemeralDocument(doc('x').context, [doc('r'), stored]);
  assert.equal(ephemeral.patient_id, 'a');
  assert.equal(ephemeral.episode_id, `carelink:${doc('x').context.event.event_id}`);
  assert.deepEqual([ephemeral.annotations, ephemeral.user_explanation.text], [[], '']);
  assert.equal(ephemeralDocument(doc('x').context, []).patient_id, 'carelink_personal');
});

test('fact IDs are removed from generated text in every common form', () => {
  assert.equal(withoutFactIds('Bolus la 11:54 [F5, F6], apoi vârf (F9) și scădere F10 și F11.'), 'Bolus la 11:54, apoi vârf și scădere.');
  assert.equal(withoutFactIds('Fără ID-uri; Fructe 20 g.'), 'Fără ID-uri; Fructe 20 g.');
  assert.equal(withoutFactIds('Bolus prea devreme (Regula 3/4), apoi vârf (regula 2).'), 'Bolus prea devreme, apoi vârf.');
});

// Tiny per-type model: one HYPER label driven by the late-bolus signal and the pre-bolus rise.
const tinyModel = { version: 2, features: ['pre_bolus_delta_30m', 'signal_late_bolus', 'recorded_carbs_g_pre_240m'], labels: ['BOLUS_AFTER_MEAL', 'CARBOHYDRATE_UNDERESTIMATION'],
  thresholds: { BOLUS_AFTER_MEAL: 0.4, CARBOHYDRATE_UNDERESTIMATION: 0.5 },
  submodels: { HYPER: { labels: ['BOLUS_AFTER_MEAL', 'CARBOHYDRATE_UNDERESTIMATION'], constants: [null, null],
    preprocessing: { median: [0, 0, 40], mean: [0, 0, 40], scale: [10, 1, 20] },
    weights: [[-1, -1], [1, -0.2], [2, 0], [0, 0.1], [0, 0], [0, 0], [0.5, 0]] } } };

test('classifier evidence: contributions add up to the score, worded in Romanian with rule text', () => {
  const features = { episode_type: 'HYPER', pre_bolus_delta_30m: 25, signal_late_bolus: 1, recorded_carbs_g_pre_240m: null };
  const evidence = labelEvidence(tinyModel, features, 'BOLUS_AFTER_MEAL');
  assert.deepEqual(evidence.map(e => e.feature), ['pre_bolus_delta_30m', 'signal_late_bolus', 'recorded_carbs_g_pre_240m']);
  const logit = -1 + evidence.reduce((sum, e) => sum + e.contribution, 0);
  assert.ok(Math.abs(scoreEpisode(tinyModel, features).BOLUS_AFTER_MEAL - 1 / (1 + Math.exp(-logit))) < 1e-9);
  const signals = [{ code: 'LATE_BOLUS', text: 'La 11:50 glicemia urca deja.' }];
  assert.deepEqual(evidenceText(evidence, signals), ['în cele 30 min dinaintea bolusului glicemia a variat cu +25 mg/dL', 'La 11:50 glicemia urca deja.',
    'nicio masă înregistrată în cele 4 ore dinaintea episodului']);
});

test('diagnosis: classifier proposals are the cause for unlabeled episodes; signals support or offer another variant', () => {
  const unlabeled = doc('u', { labels: [] });
  const classifier = [{ label: 'BOLUS_AFTER_MEAL', probability: 0.9, threshold: 0.4, suggested: true, evidence: [{ feature: 'signal_late_bolus', value: 1 }] },
    { label: 'CARBOHYDRATE_UNDERESTIMATION', probability: 0.3, threshold: 0.5, suggested: false, evidence: [] }];
  const signals = [{ code: 'LATE_BOLUS', label: 'BOLUS_AFTER_MEAL', text: 'Bolus după masă.' }];
  const diagnosis = explanationDiagnosis(unlabeled, classifier, signals);
  assert.equal(diagnosis.source, 'CLASSIFIER');
  assert.deepEqual(diagnosis.items.map(i => [i.label, i.confidence, i.evidence]), [['BOLUS_AFTER_MEAL', 'mare', ['Bolus după masă.']]]);
  // Nothing above threshold: the two strongest scores become weak hypotheses.
  const weak = explanationDiagnosis(unlabeled, classifier.map(r => ({ ...r, suggested: false })));
  assert.deepEqual(weak.items.map(i => i.confidence), ['slabă', 'slabă']);
  // Confirmed labels win over the classifier.
  assert.equal(explanationDiagnosis(doc('c', { labels: ['CARBOHYDRATE_OVERESTIMATION'] }), classifier).items[0].label, 'CARBOHYDRATE_OVERESTIMATION');
  assert.equal(signalLink({ label: 'BOLUS_AFTER_MEAL' }, ['BOLUS_AFTER_MEAL']), 'susține');
  assert.equal(signalLink({ label: 'CARBOHYDRATE_UNDERESTIMATION' }, ['CARBOHYDRATE_OVERESTIMATION']), 'altă variantă');
  assert.equal(signalLink({ code: 'BOLUS_AT_LOW' }, ['BOLUS_AFTER_MEAL']), 'context');
  const sent = explanationInput(unlabeled, [], { classifier }).input;
  assert.equal(sent.DIAGNOSTIC.sursa, 'clasificator antrenat pe adnotările utilizatorului');
  assert.equal(sent.DIAGNOSTIC.cauze[0].incredere, 'mare');
});
