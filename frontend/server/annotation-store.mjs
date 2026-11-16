import { spawn } from 'node:child_process';
import { mkdir, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
export const sql = value => value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
export class AnnotationStore {
  constructor(filename = fileURLToPath(new URL('../.private/annotations/episodes.sqlite', import.meta.url))) { this.filename = filename; }
  // `raw`: the statement returns one JSON text built by SQLite itself. The sqlite3 CLI's
  // -json mode escapes long strings very slowly (~40 s for 150 episode documents in 3.46),
  // which exceeded the 30 s timeout; SQLite's JSON functions take well under a second.
  async run(statement, { raw = false } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn('sqlite3', ['-batch', '-bail', ...(raw ? [] : ['-json']), this.filename], { stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '', size = 0;
      const timer = setTimeout(() => child.kill(), 30000);
      child.stdout.on('data', chunk => { size += chunk.length; if (size > 128 * 1024 * 1024) child.kill(); else output += chunk; });
      // SQL contains sensitive JSON; never echo SQLite's diagnostic statements.
      child.stderr.resume(); child.stdin.on('error', () => {});
      child.on('error', () => { clearTimeout(timer); reject(new Error('SQLite indisponibil. Instalează sqlite3 pentru stocarea locală.')); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error('Salvarea SQLite a eșuat sau revizia s-a schimbat. Redeschide episodul înainte de a salva.'));
        try { resolve(output.trim() ? JSON.parse(output) : []); } catch { reject(new Error('Răspuns SQLite invalid.')); }
      });
      child.stdin.end(`.timeout 10000\n.output /dev/null\nPRAGMA foreign_keys=ON;\nPRAGMA secure_delete=ON;\n.output stdout\n${statement}\n`);
    });
  }
  async ready() {
    if (!this.initialization) this.initialization = (async () => {
      await mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      await chmod(path.dirname(this.filename), 0o700);
      await this.run(`CREATE TABLE IF NOT EXISTS episodes (
        id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, dataset_id TEXT NOT NULL,
        start_at TEXT NOT NULL, end_at TEXT NOT NULL, episode_type TEXT NOT NULL,
        revision INTEGER NOT NULL, linkage_status TEXT NOT NULL DEFAULT 'current', document TEXT NOT NULL CHECK(json_valid(document)));
        CREATE INDEX IF NOT EXISTS episode_range ON episodes(patient_id,dataset_id,start_at,end_at);
        CREATE TABLE IF NOT EXISTS revisions (episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL, saved_at TEXT NOT NULL, document TEXT NOT NULL CHECK(json_valid(document)), PRIMARY KEY(episode_id,revision));
        CREATE TABLE IF NOT EXISTS imports (episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
          import_id TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY(episode_id,import_id));
        PRAGMA user_version=1;`);
      await chmod(this.filename, 0o600);
    })().catch(error => { this.initialization = null; throw error; });
    await this.initialization;
  }
  decode(row) { return row ? { ...row.document, revision: row.revision, linkage_status: row.linkage_status, source_import_ids: row.import_ids || [] } : null; }
  episodes(where = '', order = '') {
    return this.run(`SELECT coalesce(json_group_array(json_object('revision', revision, 'linkage_status', linkage_status, 'document', json(document),
      'import_ids', (SELECT json_group_array(import_id) FROM imports WHERE episode_id=e.id))), '[]') FROM (SELECT * FROM episodes ${where} ${order}) e;`, { raw: true });
  }
  async get(id) { await this.ready(); return this.decode((await this.episodes(`WHERE id=${sql(id)}`))[0]); }
  async register(document, importId) {
    await this.ready();
    const d = document, now = new Date().toISOString();
    const scope = `patient_id=${sql(d.patient_id)} AND dataset_id=${sql(d.source_dataset_id)}`;
    const overlap = `${scope} AND start_at<=${sql(d.context.event.end_at)} AND end_at>=${sql(d.context.event.start_at)} AND id<>${sql(d.episode_id)}`;
    await this.run(`BEGIN IMMEDIATE;
      CREATE TEMP TABLE new_snapshot AS SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM episodes WHERE id=${sql(d.episode_id)});
      INSERT OR IGNORE INTO episodes VALUES(${[d.episode_id, d.patient_id, d.source_dataset_id, d.context.event.start_at, d.context.event.end_at, d.episode_type, 1, 'current', JSON.stringify(d)].map(sql).join(',')});
      INSERT OR IGNORE INTO revisions VALUES(${sql(d.episode_id)},1,${sql(now)},${sql(JSON.stringify(d))});
      CREATE TEMP TABLE changed_snapshots AS SELECT id FROM episodes WHERE EXISTS(SELECT 1 FROM new_snapshot)
        AND (${overlap} OR (id=${sql(d.episode_id)} AND EXISTS(SELECT 1 FROM episodes WHERE ${overlap})));
      UPDATE episodes SET linkage_status='needs_review', revision=revision+1,
        document=json_set(document,'$.linkage_status','needs_review','$.revision',revision+1,'$.updated_at',${sql(now)})
        WHERE id IN (SELECT id FROM changed_snapshots);
      INSERT INTO revisions SELECT id,revision,${sql(now)},document FROM episodes WHERE id IN (SELECT id FROM changed_snapshots);
      INSERT OR IGNORE INTO imports VALUES(${sql(d.episode_id)},${sql(importId)},${sql(now)});
      COMMIT;`);
    return this.get(d.episode_id);
  }
  async related(document) {
    await this.ready();
    return this.run(`SELECT id AS episode_id, start_at,end_at,episode_type,linkage_status FROM episodes WHERE patient_id=${sql(document.patient_id)} AND dataset_id=${sql(document.source_dataset_id)} AND id<>${sql(document.episode_id)} AND start_at<=${sql(document.context.event.end_at)} AND end_at>=${sql(document.context.event.start_at)} ORDER BY start_at;`);
  }
  async save(document, expectedRevision) {
    await this.ready();
    await this.run(`BEGIN IMMEDIATE;
      CREATE TEMP TABLE revision_guard(value INTEGER CHECK(value=1));
      UPDATE episodes SET document=${sql(JSON.stringify(document))}, revision=revision+1, linkage_status=${sql(document.linkage_status)}
        WHERE id=${sql(document.episode_id)} AND revision=${sql(expectedRevision)};
      INSERT INTO revision_guard VALUES(changes());
      INSERT INTO revisions SELECT id,revision,${sql(document.updated_at)},document FROM episodes WHERE id=${sql(document.episode_id)};
      COMMIT;`);
    return this.get(document.episode_id);
  }
  async list() {
    await this.ready();
    return (await this.episodes('', 'ORDER BY patient_id,start_at,id')).map(row => this.decode(row));
  }
  async history(id) {
    await this.ready();
    return this.run(`SELECT coalesce(json_group_array(json_object('revision', revision, 'saved_at', saved_at, 'document', json(document))), '[]')
      FROM (SELECT * FROM revisions WHERE episode_id=${sql(id)} ORDER BY revision DESC);`, { raw: true });
  }
  async delete(id) { await this.ready(); await this.run(`BEGIN IMMEDIATE; DELETE FROM episodes WHERE id=${sql(id)}; COMMIT;`); }
}
