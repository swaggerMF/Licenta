import { readdir, readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { classifierFeatures } from './classifier-features.mjs';
import { diagnoseEpisode } from '../src/classifier-model.js';

// Must match EXTERNAL_TEST_DATASETS in frontend/ml/classifier.py.
export const EXTERNAL_TEST_DATASETS = ['carelink_personal'];

// Models routed by episode type; the newest completed run of either kind is used.
export const PER_TYPE_SETS = ['per-type', 'per-type-signals'];
const defaultDirectory = fileURLToPath(new URL('../.private/classifier-experiments/', import.meta.url));
// Versioned copy of one chosen run (npm run model:publish), used when no local run exists,
// e.g. right after cloning the repository on another machine.
export const defaultBundledModel = fileURLToPath(new URL('../models/episode-classifier.json', import.meta.url));
const validRun = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
export class ClassifierExperiments {
  constructor(directory = defaultDirectory, bundledModel = defaultBundledModel) {
    this.directory = directory;
    this.bundledModel = bundledModel;
  }
  runPath(id) {
    if (!validRun(id)) throw new Error('Experiment invalid.');
    return path.join(this.directory, 'runs', id);
  }
  async json(filename) { return JSON.parse(await readFile(filename, 'utf8')); }
  async list() {
    let entries;
    try { entries = await readdir(path.join(this.directory, 'runs'), { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return { runs: [] }; throw error; }
    const runs = [];
    for (const entry of entries.filter(e => e.isDirectory() && validRun(e.name)).sort((a, b) => b.name.localeCompare(a.name))) {
      try { runs.push(await this.json(path.join(this.runPath(entry.name), 'report.json'))); }
      catch (error) { if (error.code !== 'ENOENT') throw new Error('Un raport de experiment nu poate fi citit.'); }
    }
    return { runs };
  }
  async get(id) {
    const directory = this.runPath(id);
    try {
      const [report, predictions, benchmark] = await Promise.all([
        this.json(path.join(directory, 'report.json')), this.json(path.join(directory, 'predictions.json')),
        this.json(path.join(directory, 'benchmark.json')),
      ]);
      let validationInputs = null;
      try { validationInputs = await this.json(path.join(directory, 'validation-inputs.json')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return { report, predictions, benchmark, validation_inputs: validationInputs };
    } catch { throw new Error('Experimentul nu este disponibil sau este incomplet.'); }
  }
  notePath(run, episode) {
    // Episode identifiers are hashed by the caller-independent storage layer.
    return path.join(this.directory, 'review-notes', run, createHash('sha256').update(episode).digest('hex') + '.json');
  }
  async reviews(id) {
    const { predictions } = await this.get(id);
    const notes = {};
    for (const row of predictions) {
      try { notes[row.episode_id] = await this.json(this.notePath(id, row.episode_id)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return { notes };
  }
  async saveReview(body) {
    const { predictions } = await this.get(body.run_id);
    if (!predictions.some(p => p.episode_id === body.episode_id)) throw new Error('Episodul nu aparține evaluării.');
    if (!['unreviewed', 'annotation', 'missing_context', 'few_examples', 'unclear', 'checked'].includes(body.reason)
      || typeof body.note !== 'string' || body.note.length > 4000) throw new Error('Notă de analiză invalidă.');
    const value = { reason: body.reason, note: body.note, updated_at: new Date().toISOString() };
    const filename = this.notePath(body.run_id, body.episode_id);
    await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
    const temp = filename + '.' + randomUUID();
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await rename(temp, filename);
    return value;
  }
  // Latest completed run with a per-episode-type model; older runs remain for analysis only.
  async suggestionModel() {
    const { runs } = await this.list();
    for (const report of runs) {
      if (!PER_TYPE_SETS.includes(report.feature_set)) continue;
      try {
        const directory = this.runPath(report.run_id);
        const model = await this.json(path.join(directory, 'model.json'));
        if (model.version === 2) return { report, model };
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (!this.bundledModel) return null;
    try {
      const { model, ...report } = await this.json(this.bundledModel);
      if (PER_TYPE_SETS.includes(report.feature_set) && model?.version === 2) return { report, model };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return null;
  }
  async suggest(document, { allowReserved = false } = {}) {
    const found = await this.suggestionModel();
    if (!found) return { available: false, reason: 'Nu există încă un model antrenat. Rulează python3 frontend/ml/experiments.py.' };
    const { report, model } = found;
    // Evaluation participants are labeled without model suggestions, otherwise the
    // benchmark would measure agreement with the model instead of model quality.
    if (!allowReserved && (EXTERNAL_TEST_DATASETS.includes(document.source_dataset_id)
      || [...report.validation_patients, ...report.reserved_patients].includes(document.patient_id))) {
      return { available: false, reason: 'Participant rezervat pentru evaluare: adnotează fără sugestii ale modelului.' };
    }
    const features = classifierFeatures(document);
    return { available: true, run_id: report.run_id, created_at: report.created_at,
      train_episodes: report.train_episodes, suggestions: diagnoseEpisode(model, features) };
  }
}
