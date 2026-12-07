import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DEFAULT_MODEL_TIMEOUT_MS } from '../src/ai-timeouts.js';
import { ClassificationService as CoreClassificationService, OllamaProvider as CoreOllamaProvider } from '../src/glycemic-ai-core.js';
// The pipeline itself lives in src/glycemic-ai-core.js so the Android app can run it too.
export { PROMPT_VERSION, TAXONOMY_VERSION, SYSTEM_PROMPT, hash, explanationOptions, baseline, responseSchema, modelInput, expandSelection, validateClassification, MockProvider } from '../src/glycemic-ai-core.js';

// Desktop defaults come from the environment; the Android app passes its settings explicitly.
export class OllamaProvider extends CoreOllamaProvider {
  constructor({ model = process.env.GLYCEMIC_MODEL || 'gemma4:e4b', endpoint = process.env.GLYCEMIC_OLLAMA_URL || 'http://127.0.0.1:11434', fetchImpl = fetch, timeoutMs = Number(process.env.GLYCEMIC_TIMEOUT_MS || DEFAULT_MODEL_TIMEOUT_MS) } = {}) {
    super({ model, endpoint, fetchImpl, timeoutMs });
  }
}

export class FileClassificationStorage {
  constructor(directory) { this.directory = directory; }
  async read(key) {
    if (!/^[a-f0-9]{64}$/.test(key)) return null;
    try { return JSON.parse(await readFile(new URL(`${key}.json`, this.directory), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async write(result) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = new URL(`${result.cache_key}.${randomUUID()}.tmp`, this.directory);
    await writeFile(temporary, JSON.stringify(result), { mode: 0o600 });
    await rename(temporary, new URL(`${result.cache_key}.json`, this.directory));
  }
  async writeReview(record) {
    const directory = new URL('reviews/', this.directory);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(new URL(`${record.review_id}.json`, directory), JSON.stringify(record), { mode: 0o600 });
  }
}

export class ClassificationService extends CoreClassificationService {
  constructor({ provider = null, directory = new URL('../.private/glycemic/', import.meta.url) } = {}) {
    super({ provider, storage: new FileClassificationStorage(directory) });
    this.directory = directory;
  }
}

export function configuredService() {
  let provider = null;
  if (process.env.GLYCEMIC_AI === 'ollama') {
    try { provider = new OllamaProvider(); }
    catch { provider = { modelId: 'invalid-local-configuration', classify: async () => { throw new Error('local_model_required'); } }; }
  }
  return new ClassificationService({ provider });
}
