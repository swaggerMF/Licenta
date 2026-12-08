// In-app replacement for server/index.mjs, used by the Android build (VITE_STANDALONE).
// It answers the same /api/... paths with the same JSON, so the React components do not
// need to know whether a Node server exists. Everything is stored on the device.
import { parseCareLinkCsv } from '../carelink-csv.js';
import { mergeEntries } from '../data.js';
import { detectGlycemicEvents, extractEventContext } from '../glycemic.js';
import { ClassificationService, OllamaProvider } from '../glycemic-ai-core.js';
import { AnnotationService } from '../../server/annotation-service.mjs';
import { explainEpisode, ephemeralDocument } from '../episode-explanation.js';
import { LocalAnnotationStore, LocalClassificationStorage } from './annotation-store.js';
import { readAiSettings } from './ai-settings.js';
import bundledClassifier from '../../models/episode-classifier.json' with { type: 'json' };
import { diagnoseEpisode } from '../classifier-model.js';
import { classifierFeatures } from '../../server/classifier-features.mjs';

// The versioned classifier (npm run model:publish) is the main source of the cause in explanations.
// Evaluation participants get no proposals, as on the desktop server; personal episodes are only scored.
function classify(document, { allowReserved = false } = {}) {
  const { model, validation_patients: validation = [], reserved_patients: reserved = [] } = bundledClassifier;
  if (!allowReserved && (document.source_dataset_id === 'carelink_personal' || [...validation, ...reserved].includes(document.patient_id))) return [];
  try { return diagnoseEpisode(model, classifierFeatures(document)); } catch { return []; }
}

const MAX_CSV_CHARS = 20 * 1024 * 1024;
const UNSUPPORTED = 'Sincronizarea automată CareLink are nevoie de calculator (browser Playwright). Pe telefon exportă CSV-ul din CareLink și folosește „Importă CSV”.';

function configuredProvider(settings) {
  if (!settings.enabled) return null;
  try { return new OllamaProvider({ model: settings.model, endpoint: settings.endpoint, timeoutMs: Number(settings.timeoutMs), allowPrivateNetwork: true }); }
  catch { return { modelId: 'invalid-local-configuration', classify: async () => { throw new Error('local_model_required'); } }; }
}

function validClassifyEntries(entries) {
  return Array.isArray(entries) && entries.length <= 100000 && !entries.some(e => !e || typeof e !== 'object'
    || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(e.time || ''));
}

export function createLocalBackend({ kv, aiSettings = readAiSettings } = {}) {
  const annotationStore = new LocalAnnotationStore(kv);
  const classificationStorage = new LocalClassificationStorage(kv);
  // Settings may change in the Settings page, so services are rebuilt per request (cheap).
  const services = () => {
    const provider = configuredProvider(aiSettings());
    return { glycemic: new ClassificationService({ provider, storage: classificationStorage }),
      annotations: new AnnotationService({ store: annotationStore, provider }) };
  };
  const emptyState = { entries: [], revision: 0, dataVersion: null, importedLatest: '', updatedAt: null };
  const readState = async () => ({ ...emptyState, ...(await kv.get('state', 'entries')) });

  async function handle(path, body) {
    const get = body === undefined;
    if (get && path === '/api/carelink/status') {
      const state = await readState();
      return { state: 'idle', message: '', revision: state.revision, dataVersion: state.dataVersion, updatedAt: state.updatedAt,
        authenticated: false, requestedRange: null, windowBackgrounded: false, standalone: true };
    }
    if (get && path === '/api/carelink/entries') {
      const { entries, revision, dataVersion, importedLatest } = await readState();
      return { entries, revision, dataVersion, importedLatest };
    }
    if (path.startsWith('/api/carelink/')) throw new Error(UNSUPPORTED);
    if (!get && path === '/api/import') {
      if (typeof body.csv !== 'string') throw new Error('Lipsește fișierul CSV.');
      if (body.csv.length > MAX_CSV_CHARS) throw new Error('Fișierul sau cererea depășește limita de 20 MB.');
      const imported = parseCareLinkCsv(body.csv);
      const state = await readState();
      const next = { entries: mergeEntries(state.entries, imported),
        importedLatest: imported.reduce((latest, entry) => entry.date > latest ? entry.date : latest, ''),
        revision: state.revision + 1, dataVersion: globalThis.crypto.randomUUID(), updatedAt: new Date().toISOString() };
      await kv.write([{ store: 'state', key: 'entries', value: next }]);
      return { entries: next.entries, importedLatest: next.importedLatest };
    }
    if (!get && path === '/api/local/clear') {
      await kv.clear();
      return { cleared: true };
    }
    const { glycemic, annotations } = services();
    if (get && path === '/api/annotations') return annotations.list();
    if (!get && path.startsWith('/api/annotations/')) {
      switch (path) {
        case '/api/annotations/list': return annotations.list(body.source_dataset_id);
        case '/api/annotations/open-replace-bg': return annotations.open({ ...body, source_format: 'replace-bg' });
        case '/api/annotations/open': return annotations.open(body);
        case '/api/annotations/get': return annotations.envelope(await annotations.require(body.episode_id));
        case '/api/annotations/save': return annotations.save(body);
        case '/api/annotations/review-suggestion': return annotations.reviewSuggestion(body);
        case '/api/annotations/suggest': return annotations.suggest(body);
        case '/api/annotations/model-suggestions': return { available: false, reason: 'Sugestiile clasificatorului sunt disponibile doar în aplicația de pe calculator.' };
        case '/api/annotations/explain': {
          const document = await annotations.require(body.episode_id);
          return explainEpisode(annotations.provider, document, await annotationStore.list(), { advanced: body.advanced === true, classifier: classify(document) });
        }
        case '/api/annotations/history': return annotations.history(body.episode_id);
        case '/api/annotations/delete': return annotations.delete(body.episode_id);
        case '/api/annotations/export': return annotations.export(body.source_dataset_id);
      }
    }
    if (!get && path === '/api/glycemic/classify') {
      if (!validClassifyEntries(body.entries)) throw new Error('Invalid entries');
      const event = detectGlycemicEvents(body.entries).events.find(e => e.event_id === body.event_id);
      if (!event) throw new Error('Confirmed event not found');
      return glycemic.classify(extractEventContext(body.entries, event));
    }
    if (!get && path === '/api/glycemic/explain') {
      if (!validClassifyEntries(body.entries)) throw new Error('Invalid entries');
      const event = detectGlycemicEvents(body.entries).events.find(e => e.event_id === body.event_id);
      if (!event) throw new Error('Confirmed event not found');
      const documents = await annotationStore.list();
      const document = ephemeralDocument(extractEventContext(body.entries, event), documents);
      return explainEpisode(annotations.provider, document, documents, { advanced: body.advanced === true, classifier: classify(document, { allowReserved: true }) });
    }
    if (!get && path === '/api/glycemic/review') return { review: await glycemic.review(body) };
    throw new Error('Rută inexistentă.');
  }

  // Like the HTTP server: callers receive a structured clone, never live stored objects.
  return { handle: async (path, body) => structuredClone(await handle(path, body === undefined ? undefined : structuredClone(body))) };
}
