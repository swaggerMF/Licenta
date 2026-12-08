import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { configuredCareLinkClient } from './carelink-client.mjs';
import { parseCsvText } from './parser.mjs';
import { validateRange } from './report-range.mjs';
import { detectGlycemicEvents, extractEventContext } from '../src/glycemic.js';
import { configuredService } from './glycemic-ai.mjs';
import { AnnotationService } from './annotation-service.mjs';
import { AnnotationStore } from './annotation-store.mjs';
import { ClassifierExperiments } from './classifier-experiments.mjs';
import { explainEpisode, ephemeralDocument } from '../src/episode-explanation.js';

const MAX_BODY = 20 * 1024 * 1024;

function respond(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(data));
}

export function allowedOrigin(origin, port) {
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
      && [String(port), '5173', '4173'].includes(url.port) && url.origin === origin;
  } catch { return false; }
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new Error('Trimite datele în format JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Fișierul sau cererea depășește limita de 20 MB.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Cerere JSON invalidă.'); }
}

export function createAppServer({ connector = configuredCareLinkClient(), parseCsv = parseCsvText, glycemic = configuredService(), annotations = new AnnotationService({ store: new AnnotationStore(), provider: glycemic.provider }), experiments = new ClassifierExperiments() } = {}) {
  // One session token per running application, shared by trusted local browser clients. Never expose this service publicly.
  let token = null;
  const server = createServer(async (request, response) => {
    const port = server.address()?.port;
    const host = request.headers.host;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) return respond(response, 403, { error: 'Host nepermis.' });
    if (request.headers.origin && !allowedOrigin(request.headers.origin, port)) return respond(response, 403, { error: 'Origine nepermisă.' });
    const pathname = new URL(request.url, `http://${host}`).pathname;
    const cookie = (request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('carelink_session='))?.slice('carelink_session='.length);
    const authorized = token && /^[a-f0-9]{64}$/.test(cookie || '') && timingSafeEqual(Buffer.from(cookie), Buffer.from(token));
    // Reissue the current cookie after a restart or when another local client
    // initialized the server first. Never rotate it and invalidate other tabs.
    const fetchSite = request.headers['sec-fetch-site'];
    const localBootstrap = !fetchSite || ['same-origin', 'none'].includes(fetchSite)
      || (request.headers.origin && allowedOrigin(request.headers.origin, port));
    if (request.method === 'GET' && pathname === '/api/carelink/status' && !authorized
      && localBootstrap && (!cookie || /^[a-f0-9]{64}$/.test(cookie))) {
      token ||= randomBytes(32).toString('hex');
      response.setHeader('Set-Cookie', `carelink_session=${token}; HttpOnly; SameSite=Strict; Path=/api`);
      return respond(response, 200, connector.status());
    }
    if (!authorized) return respond(response, 401, { error: 'Sesiune locală indisponibilă. Reîncarcă pagina; după repornirea serverului, reîncearcă.' });
    if (!['GET', 'POST'].includes(request.method)) return respond(response, 405, { error: 'Metodă nepermisă.' });
    if (request.method === 'POST' && !allowedOrigin(request.headers.origin, port)) return respond(response, 403, { error: 'Origine obligatorie pentru această operație.' });
    try {
      if (request.method === 'GET' && pathname === '/api/carelink/status') {
        if (connector.state === 'awaiting_login') await connector.checkLogin?.();
        return respond(response, 200, connector.status());
      }
      if (request.method === 'GET' && pathname === '/api/carelink/entries') return respond(response, 200, { entries: connector.entries, revision: connector.revision, dataVersion: connector.dataVersion, importedLatest: connector.importedLatest });
      if (request.method === 'POST' && pathname === '/api/carelink/check-login') {
        if (!connector.context) throw new Error('Fereastra CareLink nu mai este deschisă. Reconectează-te.');
        const connected = await connector.checkLogin();
        if (!connected && connector.state === 'awaiting_login') connector.message = 'Nu am confirmat încă sesiunea. În fereastra CareLink, deschide dashboard-ul sau Reports, apoi apasă din nou Verifică sesiunea.';
        return respond(response, 200, connector.status());
      }
      if (request.method === 'POST' && pathname === '/api/carelink/login') {
        const body = await readJson(request);
        if (body.country !== undefined && (typeof body.country !== 'string' || !body.country.trim() || body.country.length > 100)) throw new Error('Țară CareLink invalidă.');
        const username = body.username ?? '';
        const password = body.password ?? '';
        if (typeof username !== 'string' || typeof password !== 'string' || username.length > 320 || password.length > 1024) throw new Error('Date de autentificare invalide.');
        if (Boolean(username) !== Boolean(password)) throw new Error('Completează utilizatorul și parola sau lasă ambele câmpuri goale pentru autentificare în CareLink.');
        connector.startLogin({ country: body.country?.trim(), username, password });
        body.password = '';
        return respond(response, 202, connector.status());
      }
      if (request.method === 'POST' && pathname === '/api/carelink/sync') {
        const body = await readJson(request);
        const range = body.range === undefined ? undefined : validateRange(body.range);
        if (!connector.context) throw new Error('Conectează-te mai întâi la CareLink.');
        if (range && !connector.authenticated) throw new Error('Finalizează autentificarea în fereastra CareLink.');
        if (connector.syncBusy || connector.parsingDownload || connector.historyBusy) throw new Error('Un export este deja în curs.');
        connector.sync(range).catch(() => {});
        return respond(response, 202, connector.status());
      }
      if (request.method === 'POST' && pathname === '/api/carelink/disconnect') {
        await connector.disconnect();
        return respond(response, 200, connector.status());
      }
      if (pathname === '/api/annotations' && request.method === 'GET') return respond(response, 200, await annotations.list());
      if (pathname === '/api/classifier/runs' && request.method === 'GET') return respond(response, 200, await experiments.list());
      if (pathname.startsWith('/api/classifier/') && request.method === 'POST') {
        const body = await readJson(request);
        if (pathname === '/api/classifier/run') return respond(response, 200, await experiments.get(body.run_id));
        if (pathname === '/api/classifier/reviews') return respond(response, 200, await experiments.reviews(body.run_id));
        if (pathname === '/api/classifier/review') return respond(response, 200, await experiments.saveReview(body));
      }
      if (pathname.startsWith('/api/annotations/') && request.method === 'POST') {
        const body = await readJson(request);
        if (pathname === '/api/annotations/list') return respond(response, 200, await annotations.list(body.source_dataset_id));
        if (pathname === '/api/annotations/open-replace-bg') return respond(response, 200, await annotations.open({ ...body, source_format: 'replace-bg' }));
        if (pathname === '/api/annotations/open') return respond(response, 200, await annotations.open(body));
        if (pathname === '/api/annotations/get') return respond(response, 200, await annotations.envelope(await annotations.require(body.episode_id)));
        if (pathname === '/api/annotations/save') return respond(response, 200, await annotations.save(body));
        if (pathname === '/api/annotations/review-suggestion') return respond(response, 200, await annotations.reviewSuggestion(body));
        if (pathname === '/api/annotations/suggest') return respond(response, 200, await annotations.suggest(body));
        if (pathname === '/api/annotations/model-suggestions') return respond(response, 200, await experiments.suggest(await annotations.require(body.episode_id)));
        if (pathname === '/api/annotations/explain') {
          const document = await annotations.require(body.episode_id);
          // The classifier is the main source of the cause; validation/reserved participants still get no suggestions.
        const proposals = await experiments.suggest(document).catch(() => null);
          return respond(response, 200, await explainEpisode(annotations.provider, document, await annotations.store.list(), { advanced: body.advanced === true, classifier: proposals?.available ? proposals.suggestions : [] }));
        }
        if (pathname === '/api/annotations/history') return respond(response, 200, await annotations.history(body.episode_id));
        if (pathname === '/api/annotations/delete') return respond(response, 200, await annotations.delete(body.episode_id));
        if (pathname === '/api/annotations/export') return respond(response, 200, await annotations.export(body.source_dataset_id));
      }
      if (request.method === 'POST' && pathname === '/api/glycemic/classify') {
        const body = await readJson(request);
        if (!Array.isArray(body.entries) || body.entries.length > 100000 || body.entries.some(e => !e || typeof e !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(e.time || ''))) throw new Error('Invalid entries');
        const event = detectGlycemicEvents(body.entries).events.find(e => e.event_id === body.event_id);
        if (!event) throw new Error('Confirmed event not found');
        const context = extractEventContext(body.entries, event);
        return respond(response, 200, await glycemic.classify(context));
      }
      if (request.method === 'POST' && pathname === '/api/glycemic/explain') {
        // Personal CareLink episode: explained directly from the loaded data, never stored as an annotation.
        const body = await readJson(request);
        if (!Array.isArray(body.entries) || body.entries.length > 100000 || body.entries.some(e => !e || typeof e !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(e.time || ''))) throw new Error('Invalid entries');
        const event = detectGlycemicEvents(body.entries).events.find(e => e.event_id === body.event_id);
        if (!event) throw new Error('Confirmed event not found');
        const documents = await annotations.store.list();
        const document = ephemeralDocument(extractEventContext(body.entries, event), documents);
        // Scoring only for the explanation: no label is proposed for annotation, so the test set stays independent.
        const proposals = await experiments.suggest(document, { allowReserved: true }).catch(() => null);
        return respond(response, 200, await explainEpisode(annotations.provider, document, documents, { advanced: body.advanced === true, classifier: proposals?.available ? proposals.suggestions : [] }));
      }
      if (request.method === 'POST' && pathname === '/api/glycemic/review') {
        return respond(response, 200, { review: await glycemic.review(await readJson(request)) });
      }
      if (request.method === 'POST' && pathname === '/api/import') {
        const body = await readJson(request);
        if (typeof body.csv !== 'string') throw new Error('Lipsește fișierul CSV.');
        try {
          const entries = await parseCsv(body.csv);
          if (connector.historyBusy || connector.parsingDownload) throw new Error('Un export este deja în curs.');
          await connector.addEntries(entries);
          return respond(response, 200, { entries: connector.entries, importedLatest: connector.importedLatest });
        }
        catch { return respond(response, 422, { error: 'CSV-ul nu a putut fi procesat de parserul C++. Verifică formatul exportului și compilatorul g++.' }); }
      }
      return respond(response, 404, { error: 'Rută inexistentă.' });
    } catch (error) {
      return respond(response, 400, { error: error.message });
    }
  });
  return { server, restore: () => connector.restoreSession?.(), close: async () => {
    if (connector.shutdown) await connector.shutdown(); else await connector.disconnect();
    await new Promise(resolve => server.close(resolve));
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.CARELINK_PORT || 3001);
  const app = createAppServer();
  app.server.listen(port, '127.0.0.1', () => {
    console.log(`CareLink local: http://127.0.0.1:${port}`);
    app.restore()?.catch(() => {});
  });
  app.server.on('error', error => { console.error(`Serverul CareLink nu poate porni (${error.code}).`); process.exit(1); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}
