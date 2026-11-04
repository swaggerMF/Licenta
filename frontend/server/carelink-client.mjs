import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CareLinkSession } from './carelink.mjs';
import { CareLinkStore, localStorageKey } from './carelink-store.mjs';
import { validateRange } from './report-range.mjs';

const DAY = 86400000;
const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
export function splitHistoryRange(range, days = 30) {
  const { from, to } = validateRange(range);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('Invalid export chunk size.');
  if ((Date.parse(to) - Date.parse(from)) / DAY > 3660) throw new Error('Select at most ten years per import.');
  const chunks = [];
  for (let start = from; start <= to;) {
    const end = shift(start, days - 1);
    chunks.push({ from: start, to: end < to ? end : to });
    start = shift(chunks.at(-1).to, 1);
  }
  return chunks;
}

// Historical transport deliberately uses the site's existing report UI. Mobile
// OAuth refresh tokens have not been shown to authorize EU historical exports.
export class CareLinkClient extends CareLinkSession {
  constructor({ store = null, intervalMs = 30 * 60 * 1000, backfillDays = 90,
    timeZone = 'Europe/Bucharest', now = () => new Date(), ...options } = {}) {
    super(options);
    if (!Number.isInteger(backfillDays) || backfillDays < 1 || backfillDays > 3660) throw new Error('Invalid CareLink backfill days.');
    if (!Number.isFinite(intervalMs) || intervalMs < 60000) throw new Error('CareLink interval must be at least one minute.');
    this.dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    Object.assign(this, { store, intervalMs, backfillDays, now });
  }

  status() {
    return { ...super.status(), state: this.historyBusy ? 'syncing' : this.state,
      persistenceEnabled: Boolean(this.store), automaticSync: Boolean(this.timer),
      lastImportedTimestamp: this.watermark || null, transport: 'browser-csv' };
  }

  async persist({ capture = true } = {}) {
    if (!this.store) return;
    if (this.storageLocked) throw new Error('CareLink storage is locked. Restart with the original storage key.');
    if (capture && this.authenticated && this.context) {
      const generation = this.generation;
      const url = new URL(this.page.url());
      if (!['https://carelink.minimed.eu', 'https://carelink.minimed.com'].includes(url.origin)) throw new Error('Untrusted CareLink page.');
      const storageState = await this.context.storageState();
      if (generation !== this.generation) return;
      this.savedSession = { origin: url.origin, storageState };
    }
    await this.store.write({ session: this.savedSession || null, entries: this.entries,
      watermark: this.watermark || null, updatedAt: this.updatedAt || null });
  }

  async addEntries(entries) {
    if (this.expectedRange && entries.some(e => e.date < this.expectedRange.from || e.date > this.expectedRange.to)) {
      throw new Error('CareLink export dates do not match the requested range.');
    }
    const previous = { entries: this.entries, revision: this.revision, dataVersion: this.dataVersion,
      importedLatest: this.importedLatest, updatedAt: this.updatedAt };
    super.addEntries(entries);
    try { await this.persist(); }
    catch (error) { Object.assign(this, previous); throw error; }
  }

  async checkLogin(generation = this.generation) {
    const wasAuthenticated = this.authenticated;
    const result = await super.checkLogin(generation);
    if (result && !wasAuthenticated && !this.restoring) {
      await this.persist();
      this.startScheduler();
    }
    return result;
  }

  authenticate() { this.startLogin(); }

  startLogin(credentials = {}) {
    if (this.restoring) throw new Error('Restaurarea sesiunii CareLink este în curs.');
    if (this.storageLocked) throw new Error('Repornește aplicația cu cheia originală de stocare CareLink.');
    return super.startLogin(credentials);
  }

  async restoreSession() {
    if (!this.store) return false;
    if (this.browser || this.restoring) throw new Error('CareLink session already active.');
    this.restoring = true;
    const generation = ++this.generation;
    try {
      this.storageLocked = true;
      const saved = await this.store.read();
      this.storageLocked = false;
      if (generation !== this.generation) return false;
      if (!saved) return false;
      if (!Array.isArray(saved.entries)) throw new Error('Invalid stored history.');
      super.addEntries(saved.entries);
      this.watermark = saved.watermark;
      this.updatedAt = saved.updatedAt;
      this.savedSession = saved.session;
      if (!saved.session) return false;
      if (!['https://carelink.minimed.eu', 'https://carelink.minimed.com'].includes(saved.session.origin)) throw new Error('Invalid stored CareLink origin.');
      this.state = 'connecting';
      await this.connect({}, generation, { headless: true, restore: true,
        storageState: saved.session.storageState, url: `${saved.session.origin}/app/reports` });
      if (generation !== this.generation) return false;
      // The SPA may need time to render after DOMContentLoaded.
      for (let attempt = 0; attempt < 10; attempt++) {
        if (await super.checkLogin(generation)) {
          if (!await this.refreshAuthentication()) return false;
          this.startScheduler();
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      // A saved access cookie may have expired while the application was off.
      // Attempt authorized renewal before asking for another interactive login.
      if (await this.refreshAuthentication({ reload: true })) {
        this.startScheduler();
        return true;
      }
      await this.requireLogin();
      return false;
    } catch {
      if (generation === this.generation) {
        await this.closeBrowser();
        this.state = 'error';
        this.message = 'Restaurarea CareLink a eșuat. Verifică cheia de stocare și conexiunea; sesiunea salvată nu a fost ștearsă.';
      }
      return false;
    } finally { this.restoring = false; }
  }

  async requireLogin(message = 'CareLink solicită autentificarea. Apasă Conectează CareLink pentru a continua.') {
    clearTimeout(this.timer);
    this.timer = null;
    await this.closeBrowser();
    this.state = 'idle';
    this.message = message;
  }

  async refreshAuthentication({ reload = false } = {}) {
    if (!this.context || !this.page) return false;
    const origin = this.restoring && reload ? this.savedSession?.origin : new URL(this.page.url()).origin;
    if (!['https://carelink.minimed.eu', 'https://carelink.minimed.com'].includes(origin)) {
      await this.requireLogin();
      return false;
    }
    const verify = async () => {
      const token = (await this.context.cookies(origin)).find(cookie => cookie.name === 'auth_tmp_token')?.value;
      const response = await this.context.request.get(`${origin}/patient/users/me`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 30000, maxRedirects: 0,
      });
      const status = response.status();
      await response.dispose();
      return status;
    };
    // Do not call the legacy renewal endpoint for an already valid session.
    // A rejection there is not evidence that the current Personal login expired.
    let status = await verify();
    if (status !== 200) {
      if (status !== 401) throw new Error(`CareLink session verification temporarily unavailable (HTTP ${status}).`);
      const token = (await this.context.cookies(origin)).find(cookie => cookie.name === 'auth_tmp_token')?.value;
      if (token) {
        const response = await this.context.request.post(`${origin}/patient/sso/reauth`, {
          headers: { Authorization: `Bearer ${token}`, Origin: origin, Referer: `${origin}/app/reports` },
          timeout: 30000, maxRedirects: 0,
        });
        const renewalStatus = response.status();
        await response.dispose();
        if (renewalStatus >= 500 || renewalStatus === 429) throw new Error('CareLink renewal temporarily unavailable.');
      }
      status = await verify();
      if (status === 401) { await this.requireLogin(); return false; }
      if (status !== 200) throw new Error(`CareLink session verification temporarily unavailable (HTTP ${status}).`);
    }
    if (reload) await this.page.goto(`${origin}/app/reports`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    let connected = false;
    for (let attempt = 0; attempt < (reload ? 10 : 1); attempt++) {
      if (await super.checkLogin()) { connected = true; break; }
      if (reload) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!connected) throw new Error('CareLink session is valid, but the Reports page is not ready.');
    await this.persist();
    return true;
  }

  async sync(range) {
    if (!range) return super.sync();
    return this.getHistoricalData(range);
  }

  exportRange(range) { return super.sync(range); }

  async getHistoricalData(range, { incremental = false } = {}) {
    const chunks = splitHistoryRange(range);
    if (this.historyBusy || this.syncBusy || this.parsingDownload) throw new Error('Un export este deja în curs.');
    this.historyBusy = true;
    const generation = this.generation;
    const imported = [];
    try {
      for (const chunk of chunks) {
        if (generation !== this.generation) throw new Error('CareLink synchronization cancelled.');
        this.expectedRange = chunk;
        const revision = this.revision;
        if (!await this.exportRange(chunk) || this.revision === revision) throw new Error('CareLink historical export did not complete.');
        if (generation !== this.generation) throw new Error('CareLink synchronization cancelled.');
        const rows = this.entries.filter(e => e.date >= chunk.from && e.date <= chunk.to);
        imported.push(...rows);
        if (incremental) {
          const previous = this.watermark;
          this.watermark = rows.reduce((latest, e) => {
            const timestamp = `${e.date}T${e.time}`;
            return timestamp > latest ? timestamp : latest;
          }, previous || '');
          try { await this.persist(); } catch (error) { this.watermark = previous; throw error; }
        }
      }
      return { entries: imported, range, transport: 'browser-csv' };
    } finally { this.expectedRange = null; this.historyBusy = false; }
  }

  async synchronize() {
    if (this.historyBusy || this.syncBusy || this.parsingDownload) return;
    if (!await this.refreshAuthentication()) return;
    const parts = Object.fromEntries(this.dateFormatter.formatToParts(this.now()).map(p => [p.type, p.value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const to = shift(today, -1); // Completed pump-local days; today's upload can be partial.
    const from = this.watermark ? shift(this.watermark.slice(0, 10), -2) : shift(to, 1 - this.backfillDays);
    if (from <= to) await this.getHistoricalData({ from, to }, { incremental: true });
  }

  startScheduler() {
    if (!this.store || this.timer) return;
    const generation = this.generation;
    const tick = async () => {
      try { await this.synchronize(); }
      catch {
        if (generation === this.generation) {
          this.state = 'error';
          this.message = 'Sincronizarea automată a eșuat; datele importate sunt păstrate. Se va reîncerca la următorul interval.';
        }
      }
      this.timer = null;
      if (generation === this.generation && this.authenticated) {
        this.timer = setTimeout(tick, this.intervalMs);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
  }

  async shutdown() {
    clearTimeout(this.timer);
    this.timer = null;
    this.generation++;
    await this.downloadQueue;
    try { if (!this.storageLocked) await this.persist(); } finally { await this.closeBrowser(); }
  }

  async disconnect() {
    await this.shutdown();
    this.savedSession = null;
    this.watermark = null;
    await this.persist({ capture: false });
    this.state = 'idle';
    this.message = '';
    this.syncBusy = false;
  }
}

export function configuredCareLinkClient({ env = process.env,
  directory = fileURLToPath(new URL('../.private/carelink/', import.meta.url)) } = {}) {
  const key = env.CARELINK_STORAGE_KEY ?? localStorageKey(directory);
  return new CareLinkClient({
    store: new CareLinkStore(path.join(directory, 'state.enc'), key),
    timeZone: env.CARELINK_TIMEZONE || 'Europe/Bucharest',
    backfillDays: Number(env.CARELINK_BACKFILL_DAYS || 90),
    intervalMs: Number(env.CARELINK_SYNC_MINUTES || 30) * 60000,
  });
}
