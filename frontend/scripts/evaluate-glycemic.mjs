// Generated labels are never a reference standard.
import { readFile } from 'node:fs/promises';
import { TAXONOMY } from '../src/glycemic.js';
const [truthPath, predictionsPath] = process.argv.slice(2);
if (!truthPath || !predictionsPath) throw new Error('Usage: node scripts/evaluate-glycemic.mjs independent-truth.json classifications.json');
const truth = JSON.parse(await readFile(truthPath, 'utf8'));
const predictions = JSON.parse(await readFile(predictionsPath, 'utf8'));
if (truth.provenance !== 'independent-human-review' || truth.split !== 'held-out' || !Array.isArray(truth.events) || !truth.events.length) throw new Error('Held-out independently reviewed labels required');
const byId = new Map(predictions.map(p => [p.classification.event_id, p]));
if (byId.size !== predictions.length || new Set(truth.events.map(e => e.event_id)).size !== truth.events.length) throw new Error('Duplicate event IDs');
const counts = Object.fromEntries(TAXONOMY.map(label => [label, { tp: 0, fp: 0, fn: 0 }]));
let abstentions = 0, abstentionMatches = 0;
for (const event of truth.events) {
  const prediction = byId.get(event.event_id);
  if (!prediction || typeof event.abstention_appropriate !== 'boolean' || !Array.isArray(event.labels) || event.labels.some(l => !TAXONOMY.includes(l))) throw new Error('Missing prediction or invalid reference');
  for (const label of TAXONOMY) {
    const expected = event.labels.includes(label), actual = prediction.classification.labels.includes(label);
    if (expected && actual) counts[label].tp++;
    else if (actual) counts[label].fp++;
    else if (expected) counts[label].fn++;
  }
  const abstained = Boolean(prediction.classification.abstention_reason);
  abstentions += Number(abstained); abstentionMatches += Number(abstained === event.abstention_appropriate);
}
const ratio = (a, b) => b ? a / b : null;
const labels = Object.fromEntries(Object.entries(counts).map(([label, { tp, fp, fn }]) => [label, { tp, fp, fn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), f1: ratio(2 * tp, 2 * tp + fp + fn) }]));
console.log(JSON.stringify({ examples: truth.events.length, labels, abstention_rate: abstentions / truth.events.length, abstention_agreement: abstentionMatches / truth.events.length,
  limitations: ['Reference independence and patient separation require human verification.', 'Not an estimate of clinical causation accuracy.', 'Grounding, invented facts, repeated-run stability and field-ablation experiments require separate review.'] }, null, 2));
