import { STANDALONE } from './platform.js';

const CONNECTION_MESSAGE = 'Conexiunea cu serverul local s-a întrerupt. Verifică terminalul cu npm run dev.';

function connectionError(message = CONNECTION_MESSAGE) {
  const error = new Error(message);
  error.code = 'CONNECTION_UNAVAILABLE';
  return error;
}

let localBackend;
async function localRequest(path, body, signal, timeoutMs) {
  if (!localBackend) localBackend = Promise.all([import('./local-backend/index.js'), import('./local-backend/kv.js')])
    .then(([{ createLocalBackend }, { IndexedDbKV }]) => createLocalBackend({ kv: new IndexedDbKV() }));
  const backend = await localBackend;
  let cleanup;
  // Abort/timeout only stop waiting; as with the HTTP server, a started write may still complete.
  const stopped = new Promise((_, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => reject(new Error('Operația a durat prea mult. Reîncearcă.')), timeoutMs);
    cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
  });
  try { return await Promise.race([backend.handle(path, body), stopped]); }
  catch (error) {
    if (error?.message === 'model_timeout') throw new Error('Modelul Ollama nu a terminat în timpul alocat. Reîncearcă sau mărește timpul în Setări.');
    throw error;
  } finally { cleanup?.(); }
}

export async function carelinkRequest(path, body, signal, timeoutMs = 15000) {
  if (STANDALONE) return localRequest(path, body, signal, timeoutMs);
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      // Never retry POST automatically: a login/export may have reached the server.
      response = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw connectionError();
    }
    let data;
    try { data = await response.json(); }
    catch (error) {
      if (signal?.aborted) throw error;
      throw connectionError();
    }
    if (!response.ok) {
      if (response.status >= 500) throw connectionError();
      if (data?.error === 'model_timeout') throw new Error('Modelul local nu a terminat în timpul alocat. Reîncearcă; pentru mai mult timp, repornește serverul cu GLYCEMIC_TIMEOUT_MS=300000.');
      throw new Error(data?.error || 'Cererea către serverul local nu a putut fi finalizată.');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw connectionError();
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
