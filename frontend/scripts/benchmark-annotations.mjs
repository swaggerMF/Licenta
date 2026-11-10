// Synthetic only: never opens the annotation database or writes a reviewed label.
import { OllamaProvider } from '../server/glycemic-ai.mjs';
import { suggestAnnotations } from '../server/annotation-llm.mjs';
import { syntheticEntries } from '../test-fixtures/glycemic-demo.mjs';
import { detectGlycemicEvents, extractEventContext } from '../src/glycemic.js';
const entries = syntheticEntries();
const event = detectGlycemicEvents(entries).events[0];
const doc = { episode_id: 'synthetic', patient_id: 'synthetic', context_hash: 'synthetic', source_dataset_id: 'synthetic',
  episode_type: event.type, context: extractEventContext(entries, event), user_explanation: { text: '', language: 'ro' } };
const provider = new OllamaProvider({ model: process.env.GLYCEMIC_MODEL || 'qwen3:8b', timeoutMs: 60000 });
const started = performance.now();
try {
  const result = await suggestAnnotations(provider, doc);
  console.log(JSON.stringify({ model: provider.modelId, elapsed_ms: Math.round(performance.now() - started), timing: result.timing, labels: result.annotations.map(a => a.label) }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ model: provider.modelId, elapsed_ms: Math.round(performance.now() - started), error: error.message }));
  process.exitCode = 1;
}
