export const ANNOTATION_SCHEMA_VERSION = '1.0';
export const ANNOTATION_TAXONOMY_VERSION = '1.0';
const groups = {
  MEAL_CONTEXT: ['CARBOHYDRATE_UNDERESTIMATION', 'CARBOHYDRATE_OVERESTIMATION', 'UNRECORDED_MEAL', 'MEAL_TIMING_DIFFERENCE'],
  INSULIN_CONTEXT: ['BOLUS_AT_MEAL_START', 'BOLUS_BEFORE_MEAL', 'BOLUS_AFTER_MEAL', 'MISSED_BOLUS_REPORTED', 'MULTIPLE_BOLUSES', 'SUSPECTED_INFUSION_ISSUE'],
  OTHER_CONTEXT: ['EXERCISE_REPORTED', 'STRESS_REPORTED', 'ILLNESS_REPORTED', 'SLEEP_RELATED_CONTEXT', 'OTHER_USER_REPORTED_FACTOR'],
  OBSERVED_PATTERN: ['TRANSIENT_POST_MEAL_HYPER', 'PERSISTENT_POST_MEAL_HYPER', 'POST_BOLUS_HYPO', 'PROLONGED_HYPO', 'COMPLEX_GLYCEMIC_EXCURSION'],
  UNCERTAINTY: ['UNKNOWN_CONTEXT', 'INSUFFICIENT_DATA', 'MULTIPLE_POSSIBLE_EXPLANATIONS'],
};
export const ANNOTATION_TAXONOMY = Object.entries(groups).flatMap(([category, labels]) => labels.map(label => ({ label, category })));
export const SOURCES = ['USER_REPORTED', 'MACHINE_INFERRED'];
export const CERTAINTIES = ['UNREVIEWED', 'USER_CONFIRMED', 'UNCERTAIN', 'UNKNOWN'];
export const CAUSAL_STATUSES = ['NOT_ASSERTED', 'POSSIBLE_CONTRIBUTOR', 'UNKNOWN'];
export function newAnnotation(label = 'UNKNOWN_CONTEXT') {
  return { label, category: ANNOTATION_TAXONOMY.find(item => item.label === label)?.category,
    source: 'USER_REPORTED', certainty: 'UNKNOWN', description: '', evidence_references: [], causal_status: 'NOT_ASSERTED', reviewed: false };
}
function fail(message) { throw new Error(`Adnotare invalidă: ${message}`); }
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail('câmpuri necunoscute');
}
export function boundedText(value, max, name) {
  if (typeof value !== 'string' || value.length > max) fail(name);
  return value;
}
export function validateAnnotations(value, context, { model = false } = {}) {
  if (!Array.isArray(value) || value.length > 40) fail('lista etichetelor');
  const ids = new Set(context.observations.map(item => item.id));
  const labels = new Set();
  return value.map(row => {
    object(row, ['label', 'category', 'source', 'certainty', 'description', 'evidence_references', 'causal_status', 'reviewed']);
    const definition = ANNOTATION_TAXONOMY.find(item => item.label === row.label);
    if (!definition || definition.category !== row.category) fail('etichetă sau categorie');
    if (labels.has(row.label)) fail('etichetă duplicată; păstrează o singură intrare pentru fiecare etichetă');
    labels.add(row.label);
    if (!SOURCES.includes(row.source) || !CERTAINTIES.includes(row.certainty) || !CAUSAL_STATUSES.includes(row.causal_status) || typeof row.reviewed !== 'boolean') fail('proveniență sau revizuire');
    if (row.reviewed && row.certainty === 'UNREVIEWED') fail('certitude nerevizuită pentru o etichetă aprobată');
    if (row.certainty === 'USER_CONFIRMED' && (!row.reviewed || row.source !== 'USER_REPORTED')) fail('confirmare nesusținută');
    if (!Array.isArray(row.evidence_references) || row.evidence_references.length > 50 || row.evidence_references.some(id => !ids.has(id))) fail('referință la o observație inexistentă');
    if (model && (row.source !== 'MACHINE_INFERRED' || row.reviewed || row.certainty !== 'UNREVIEWED')) fail('modelul nu poate confirma adnotări');
    return { ...row, description: boundedText(row.description, 2000, 'descriere'), evidence_references: [...new Set(row.evidence_references)] };
  });
}
export function validateFacts(value, explanation, { model = false } = {}) {
  if (!Array.isArray(value) || value.length > 40) fail('fapte raportate');
  return value.map(row => {
    object(row, ['text', 'quote', 'source', 'reviewed']);
    boundedText(row.text, 2000, 'fapt raportat'); boundedText(row.quote, 2000, 'citat');
    if (row.source !== 'USER_REPORTED' || typeof row.reviewed !== 'boolean' || (model && row.reviewed)) fail('proveniența faptului');
    if (!row.quote.trim() || !explanation.includes(row.quote)) fail('citatul nu apare în explicația originală');
    return { ...row };
  });
}
// JSON Schema sent to Ollama; runtime validation above also enforces reference membership and quotes.
export const SUGGESTION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['annotations', 'reported_facts'], properties: {
    annotations: { type: 'array', maxItems: 40, items: { type: 'object', additionalProperties: false,
      required: ['label', 'category', 'source', 'certainty', 'description', 'evidence_references', 'causal_status', 'reviewed'], properties: {
        label: { type: 'string', enum: ANNOTATION_TAXONOMY.map(item => item.label) },
        category: { type: 'string', enum: Object.keys(groups) }, source: { const: 'MACHINE_INFERRED' }, certainty: { const: 'UNREVIEWED' },
        description: { type: 'string', maxLength: 2000 }, evidence_references: { type: 'array', maxItems: 50, items: { type: 'string' } },
        causal_status: { type: 'string', enum: CAUSAL_STATUSES }, reviewed: { const: false },
      } } },
    reported_facts: { type: 'array', maxItems: 40, items: { type: 'object', additionalProperties: false, required: ['text', 'quote', 'source', 'reviewed'], properties: {
      text: { type: 'string', maxLength: 2000 }, quote: { type: 'string', maxLength: 2000 }, source: { const: 'USER_REPORTED' }, reviewed: { const: false },
    } } },
  },
};
export function validateSuggestion(value, context, explanation) {
  object(value, ['annotations', 'reported_facts']);
  return { annotations: validateAnnotations(value.annotations, context, { model: true }), reported_facts: validateFacts(value.reported_facts, explanation, { model: true }) };
}
