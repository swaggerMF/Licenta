// Ollama settings for the Android app. The phone cannot run the model itself, so the user may
// point it at Ollama on a computer in the same private network (see docs/android.md).
import { DEFAULT_MODEL_TIMEOUT_MS } from '../ai-timeouts.js';

const KEY = 'ted-ai-settings';
export const DEFAULT_AI_SETTINGS = { enabled: false, endpoint: '', model: '', timeoutMs: DEFAULT_MODEL_TIMEOUT_MS };

export function readAiSettings() {
  try { return { ...DEFAULT_AI_SETTINGS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { ...DEFAULT_AI_SETTINGS }; }
}

export function writeAiSettings(settings) {
  localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_AI_SETTINGS, ...settings }));
}
