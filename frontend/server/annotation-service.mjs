import { replaceBgEpisodeContext } from '../src/replace-bg-episodes.js';
import { hashJson as hash } from '../src/sha256.js';
import { detectGlycemicEvents, extractEventContext, normalizedObservations, deterministicLabels } from '../src/glycemic.js';
import { ANNOTATION_SCHEMA_VERSION, ANNOTATION_TAXONOMY_VERSION, boundedText, validateAnnotations, validateFacts } from '../src/annotation-schema.js';
import { suggestAnnotations } from './annotation-llm.mjs';
import { exportAnnotations } from './annotation-export.mjs';
function pseudonym(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw new Error('Folosește identificatori pseudonimi de 1–80 caractere: litere, cifre, _ sau -.');
  return value;
}
function validateEntries(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 100000 || entries.some(row => !row || typeof row !== 'object'
    || !/^\d{4}-\d{2}-\d{2}$/.test(row.date || '') || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(row.time || '')
    || (row.bg != null && (typeof row.bg !== 'number' || !Number.isFinite(row.bg)))
    || (row.units != null && (typeof row.units !== 'number' || !Number.isFinite(row.units)))
    || (row.carbs != null && (typeof row.carbs !== 'number' || !Number.isFinite(row.carbs))))) throw new Error('Observații de episod invalide.');
}
// No Node APIs: the same service runs in the Android app with an IndexedDB store.
// store: AnnotationStore (SQLite, server) or IndexedDbAnnotationStore (src/local-backend).
export class AnnotationService {
  constructor({ store, provider = null } = {}) {
    if (!store) throw new Error('AnnotationService requires a store.');
    this.store = store; this.provider = provider;
  }
  async require(id) {
    if (typeof id !== 'string' || !/^ann-[a-f0-9]{64}$/.test(id)) throw new Error('Identificator de adnotare invalid.');
    const document = await this.store.get(id);
    if (!document) throw new Error('Adnotarea nu mai există. Redeschide episodul.');
    return document;
  }
  async envelope(document) { return { document, related: await this.store.related(document), storage: { database_path: this.store.filename } }; }
  async open(body) {
    if (!body || typeof body !== 'object' || ![undefined, 'carelink', 'replace-bg'].includes(body.source_format)) throw new Error('Formatul sursei de adnotare nu este acceptat.');
    if (body.source_format !== 'replace-bg' && Array.isArray(body.rows)) throw new Error('Datele Replace-BG trebuie trimise pe ruta de adnotare Replace-BG.');
    let patientId, datasetId, context, policy, importObservations;
    if (body.source_format === 'replace-bg') {
      const participant = pseudonym(body.participant_id);
      patientId = `replace-bg-${participant}`; datasetId = 'replace-bg';
      ({ context, policy } = replaceBgEpisodeContext(body.rows, participant, body.event_id));
      importObservations = context.source_rows;
    } else {
      validateEntries(body.entries);
      patientId = pseudonym(body.patient_id); datasetId = pseudonym(body.source_dataset_id);
      const detection = detectGlycemicEvents(body.entries);
      const selected = detection.events.find(item => item.event_id === body.event_id);
      if (!selected) throw new Error('Episod confirmat negăsit în observațiile trimise.');
      context = extractEventContext(body.entries, selected); policy = detection.policy;
      importObservations = normalizedObservations(body.entries);
    }
    const event = context.event;
    const contextHash = hash({ context, policy });
    const episodeId = `ann-${hash({ patientId, datasetId, contextHash })}`;
    const importId = `import-${hash({ patientId, datasetId, observations: importObservations })}`;
    const now = new Date().toISOString();
    const document = {
      schema_version: ANNOTATION_SCHEMA_VERSION, taxonomy_version: ANNOTATION_TAXONOMY_VERSION,
      episode_id: episodeId, detector_event_id: event.event_id, episode_type: event.type,
      patient_id: patientId, source_dataset_id: datasetId, initial_import_id: importId, context_hash: contextHash,
      context, detection_policy: policy, annotation_status: 'draft', linkage_status: 'current',
      user_explanation: { text: '', language: 'ro', source: 'USER_REPORTED' }, original_user_explanation: null,
      reported_facts: [], annotations: [], suggestions: [],
      observed_patterns: deterministicLabels(context).map(label => ({ label, source: 'DETERMINISTIC_RULES', causal_status: 'NOT_ASSERTED', rule_version: 'glycemic-policy-v1' })),
      missing_information: context.missing_fields, review: { reviewed_by: null, reviewed_at: null },
      created_at: now, updated_at: now, revision: 1,
    };
    return this.envelope(await this.store.register(document, importId));
  }
  async save(body) {
    const current = await this.require(body.episode_id);
    if (!Number.isSafeInteger(body.revision) || body.revision !== current.revision) throw new Error('Revizie schimbată. Redeschide episodul pentru a evita suprascrierea.');
    const text = boundedText(body.explanation, 12000, 'explicație');
    const language = boundedText(body.language, 20, 'limbă');
    if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)) throw new Error('Cod de limbă invalid.');
    if (!['draft', 'reviewed'].includes(body.status)) throw new Error('Stare de revizuire invalidă.');
    let annotations = validateAnnotations(body.annotations, current.context);
    let facts = validateFacts(body.reported_facts, text);
    const explanationChanged = text !== current.user_explanation.text;
    // Approval is an explicit review of the submitted explanation, not an implicit confirmation by saving a draft.
    const reviewedCurrentExplanation = body.status === 'reviewed' && body.reviewed_explanation_text === text;
    if (explanationChanged && !reviewedCurrentExplanation) {
      annotations = annotations.map(row => ({ ...row, reviewed: false, certainty: row.certainty === 'USER_CONFIRMED' ? 'UNCERTAIN' : row.certainty }));
      facts = facts.map(row => ({ ...row, reviewed: false }));
    }
    if (body.status === 'reviewed' && (!annotations.length || annotations.some(row => !row.reviewed) || facts.some(row => !row.reviewed))) throw new Error('Revizuiește explicit fiecare etichetă și fapt pentru explicația curentă înainte de aprobarea episodului.');
    if (body.status === 'reviewed' && current.linkage_status === 'needs_review' && body.acknowledge_changed_context !== true) throw new Error('Confirmă reverificarea contextului modificat.');
    const now = new Date().toISOString();
    const document = { ...current, user_explanation: { text, language, source: 'USER_REPORTED' },
      original_user_explanation: current.original_user_explanation ?? (text.trim() ? { text, language, source: 'USER_REPORTED', saved_at: now } : null),
      annotations, reported_facts: facts, annotation_status: body.status,
      ...(current.ai_justification ? { ai_justification: { ...current.ai_justification, reviewed: false } } : {}),
      linkage_status: body.status === 'reviewed' && body.acknowledge_changed_context === true ? 'current' : current.linkage_status,
      review: { reviewed_by: body.status === 'reviewed' ? 'USER' : null, reviewed_at: body.status === 'reviewed' ? now : null },
      updated_at: now, revision: current.revision + 1 };
    return this.envelope(await this.store.save(document, current.revision));
  }
  async suggest(body) {
    const current = await this.require(body.episode_id);
    if (body.revision !== current.revision) throw new Error('Revizie schimbată. Redeschide episodul.');
    const batch = await suggestAnnotations(this.provider, current, await this.store.list());
    const document = { ...current, suggestions: [...current.suggestions, { ...batch, suggestion_id: hash(batch), explanation_revision: current.revision,
      explanation_text: current.user_explanation.text }], updated_at: new Date().toISOString(), revision: current.revision + 1 };
    return this.envelope(await this.store.save(document, current.revision));
  }
  async reviewSuggestion(body) {
    const current = await this.require(body.episode_id);
    if (body.revision !== current.revision) throw new Error('Revizie schimbată. Redeschide episodul.');
    const batch = current.suggestions.find(item => item.suggestion_id === body.suggestion_id);
    if (!batch || (current.suggestion_reviews || []).some(r => r.suggestion_id === body.suggestion_id)) throw new Error('Propunerea nu mai este disponibilă pentru revizuire.');
    if (!['approved', 'rejected'].includes(body.decision)) throw new Error('Decizie invalidă.');
    const now = new Date().toISOString();
    let changes = {};
    if (body.decision === 'approved') {
      if (body.confirm_review !== true) throw new Error('Confirmă verificarea etichetelor, faptelor și justificării.');
      if (batch.explanation_text !== current.user_explanation.text) throw new Error('Relatarea a fost modificată. Generează o propunere nouă.');
      if (current.linkage_status !== 'current') throw new Error('Reverifică mai întâi contextul modificat în editorul manual.');
      if (current.annotation_status === 'reviewed') throw new Error('Episodul este deja aprobat. Folosește editorul manual pentru modificări.');
      const rationale = boundedText(body.rationale, 4000, 'justificare AI');
      if (!rationale.trim()) throw new Error('Completează justificarea.');
      // The single explicit confirmation reviews the entire displayed candidate, never a hidden batch.
      const annotations = validateAnnotations(body.annotations, current.context).map(row => ({ ...row,
        source: 'MACHINE_INFERRED', reviewed: true, certainty: row.certainty === 'UNKNOWN' ? 'UNKNOWN' : 'UNCERTAIN' }));
      if (!annotations.length) throw new Error('Păstrează cel puțin o etichetă, inclusiv context necunoscut.');
      const facts = validateFacts(body.reported_facts, current.user_explanation.text).map(row => ({ ...row, reviewed: true }));
      changes = { annotations, reported_facts: facts, annotation_status: 'reviewed',
        ai_justification: { text: rationale, source: 'MACHINE_INFERRED', suggestion_id: batch.suggestion_id,
          original_text: batch.rationale || '', edited_by_user: rationale !== batch.rationale, reviewed: true, reviewed_at: now },
        review: { reviewed_by: 'USER', reviewed_at: now } };
    }
    const document = { ...current, ...changes, suggestion_reviews: [...(current.suggestion_reviews || []),
      { suggestion_id: batch.suggestion_id, decision: body.decision, reviewed_at: now }],
      revision: current.revision + 1, updated_at: now };
    return this.envelope(await this.store.save(document, current.revision));
  }
  async export(datasetId) {
    if (datasetId !== undefined) pseudonym(datasetId);
    return exportAnnotations((await this.store.list()).filter(d => datasetId === undefined || d.source_dataset_id === datasetId));
  }
  async history(id) { await this.require(id); return { revisions: await this.store.history(id) }; }
  async delete(id) { await this.require(id); await this.store.delete(id); return { deleted: true }; }
  async list(datasetId) {
    if (datasetId !== undefined) pseudonym(datasetId);
    return { episodes: (await this.store.list()).filter(d => datasetId === undefined || d.source_dataset_id === datasetId).map(d => ({ episode_id: d.episode_id, patient_id: d.patient_id, source_dataset_id: d.source_dataset_id,
      start_at: d.context.event.start_at, end_at: d.context.event.end_at, status: d.annotation_status, linkage_status: d.linkage_status, revision: d.revision, time_axis: d.context.time_axis?.kind || 'DEVICE_LOCAL', pending_suggestions: d.suggestions.filter(s => !(d.suggestion_reviews || []).some(r => r.suggestion_id === s.suggestion_id) && s.explanation_text === d.user_explanation.text).length })) };
  }
}
