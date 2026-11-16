// Feature extraction only; database access is read-only in the Python CLI.
import { episodeFeatures } from '../server/annotation-export.mjs';
import { bolusCurveFeatures } from '../server/classifier-features.mjs';
import { createHash } from 'node:crypto';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const documents = JSON.parse(input);
process.stdout.write(JSON.stringify(documents.map(document => ({
  id: document.episode_id,
  patient: document.patient_id,
  labels: [...new Set(document.annotations.filter(a => a.reviewed).map(a => a.label))],
  context_sha256: createHash('sha256').update(JSON.stringify(document.context)).digest('hex'),
  features: { ...episodeFeatures(document), ...bolusCurveFeatures(document) },
}))));
