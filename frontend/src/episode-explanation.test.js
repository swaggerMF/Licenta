import test from 'node:test';
import assert from 'node:assert/strict';
import { OllamaProvider } from './glycemic-ai-core.js';
import { explainEpisode, explanationLabels, explanationExamples, insulinParameters, checkExplanation, explanationInput } from './episode-explanation.js';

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
  assert.match(examples[0].user_explanation, /timpul de așteptare/);
});

test('advanced parameters: ratio used and REPLACE-BG wizard settings converted from mmol/L', () => {
  assert.deepEqual(insulinParameters(doc('a')), [{ masa_la_min: -10, carbohidrati_g: 50, bolus_u: 5, raport_folosit_g_per_u: 10,
    raport_setat_g_per_u: 10, sensibilitate_mg_dl_per_u: 40, tinta_mg_dl: '100–110', insulina_activa_u: null }]);
});

test('checks flag invented fact IDs, numbers, hypo called normal and doses against the formula', () => {
  const prepared = explanationInput(doc('a'), [], { advanced: true });
  const result = { cronologie: [{ de_la_min: 0, pana_la_min: 60, text: 'Urcă la 999 mg/dL.', fapte: ['F99'] }],
    context_probabil: [{ text: 'Glicemia de 58 este normală.', fapte: ['F1'] }], recomandari: [],
    doze_sugerate: [{ masa_la_min: -10, bolus_unitati: 9, asteptare_inainte_de_masa_min: 15, calcul: '50/10=5' }] };
  const warnings = checkExplanation(result, { ...prepared, advanced: false });
  assert.ok(warnings.some(w => w.includes('F99')));
  assert.ok(warnings.some(w => w.includes('999')));
  assert.ok(warnings.some(w => w.includes('sub 70')));
  assert.ok(checkExplanation(result, { ...prepared, advanced: true }).some(w => w.includes('formula') && w.includes('5 U')));
});

test('explainEpisode sends facts, glossary and examples; simple mode has no dose field', async () => {
  const output = { cronologie: [{ de_la_min: -10, pana_la_min: 60, text: 'Bolus dat cu glicemia stabilă, apoi creștere.', fapte: ['F1'] }],
    context_probabil: [{ text: 'Moment al bolusului.', fapte: ['F1'] }], recomandari: [{ text: 'Discută momentul bolusului cu medicul.', fapte: [] }] };
  const provider = reply(output);
  const explained = await explainEpisode(provider, doc('t'), [doc('x2', { shift: 20000 })]);
  const sent = JSON.parse(reply.request.messages[1].content);
  assert.ok(sent.FAPTE.some(line => line.includes('bolus 5 U')));
  assert.match(sent.ETICHETE.definitii[0], /BOLUS_AFTER_MEAL: Bolusul a fost dat după/);
  assert.equal(sent.EXEMPLE.length, 1);
  assert.equal(sent.PARAMETRI, undefined);
  assert.equal(reply.request.options.num_ctx, 8192);
  assert.equal(reply.request.format.properties.doze_sugerate, undefined);
  assert.deepEqual(explained.warnings, []);
  assert.equal(explained.result.doze_sugerate, undefined);
  await explainEpisode(provider, doc('t'), [], { advanced: true });
  assert.ok(reply.request.format.properties.doze_sugerate);
  assert.match(reply.request.messages[0].content, /Modul avansat/);
  await assert.rejects(() => explainEpisode(null, doc('t'), []), /Ollama local nu este activ/);
});
