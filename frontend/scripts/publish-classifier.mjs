// Copies one trained per-type run into frontend/models/ so the model is versioned in git.
// Usage: npm run model:publish [-- <run_id>]   (default: newest completed per-type or per-type-signals run)
// Only weights, thresholds and the participant split are kept; training rows,
// predictions and validation inputs stay in .private/.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ClassifierExperiments, defaultBundledModel, PER_TYPE_SETS } from '../server/classifier-experiments.mjs';

const experiments = new ClassifierExperiments(undefined, null);
const requested = process.argv[2];
const { runs } = await experiments.list();
const report = runs.find(r => PER_TYPE_SETS.includes(r.feature_set) && (!requested || r.run_id === requested));
if (!report) {
  console.error(requested ? `Nu există o rulare per-type cu id-ul ${requested}.` : 'Nu există nicio rulare per-type. Rulează python3 frontend/ml/experiments.py.');
  process.exit(1);
}
const model = await experiments.json(path.join(experiments.runPath(report.run_id), 'model.json'));
if (model.version !== 2) { console.error('Modelul rulării nu are versiunea 2.'); process.exit(1); }

const bundle = {
  run_id: report.run_id,
  created_at: report.created_at,
  feature_set: report.feature_set,
  benchmark_sha256: report.benchmark_sha256,
  training_snapshot_sha256: report.training_snapshot_sha256,
  implementation_sha256: report.implementation_sha256,
  train_episodes: report.train_episodes,
  // Required: evaluation participants must never receive suggestions.
  validation_patients: report.validation_patients,
  reserved_patients: report.reserved_patients,
  model,
};
await mkdir(path.dirname(defaultBundledModel), { recursive: true });
await writeFile(defaultBundledModel, JSON.stringify(bundle, null, 2) + '\n');
console.log(`Model publicat: ${report.run_id} -> ${path.relative(process.cwd(), defaultBundledModel)}`);
