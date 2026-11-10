// On-device replacement for server/annotation-store.mjs (which shells out to sqlite3).
// Same interface and the same semantics: optimistic revisions, a revision history per
// episode, import links, and "needs_review" marking of overlapping snapshots.
const overlaps = (row, document) => row.patient_id === document.patient_id && row.dataset_id === document.source_dataset_id
  && row.start_at <= document.context.event.end_at && row.end_at >= document.context.event.start_at;
const revisionKey = (id, revision) => `${id}:${String(revision).padStart(10, '0')}`;

export class LocalAnnotationStore {
  constructor(kv) {
    this.kv = kv;
    this.filename = 'IndexedDB (stocare privată a aplicației)';
    this.queue = Promise.resolve();
  }
  // Serialise every operation, like SQLite's BEGIN IMMEDIATE: read-check-write cannot interleave.
  exclusive(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }
  decode(row) { return row ? { ...row.document, revision: row.revision, linkage_status: row.linkage_status, source_import_ids: [...row.import_ids] } : null; }
  async get(id) { return this.decode(await this.kv.get('episodes', id)); }
  register(document, importId) {
    return this.exclusive(async () => {
      const d = document, now = new Date().toISOString();
      const ops = [];
      let row = await this.kv.get('episodes', d.episode_id);
      if (!row) {
        row = { id: d.episode_id, patient_id: d.patient_id, dataset_id: d.source_dataset_id, start_at: d.context.event.start_at,
          end_at: d.context.event.end_at, episode_type: d.episode_type, revision: 1, linkage_status: 'current', document: d, import_ids: [] };
        ops.push({ store: 'revisions', key: revisionKey(d.episode_id, 1), value: { episode_id: d.episode_id, revision: 1, saved_at: now, document: d } });
        const others = (await this.kv.getAll('episodes')).filter(other => other.id !== d.episode_id && overlaps(other, d));
        // A new snapshot that overlaps existing ones marks all of them, itself included, for review.
        for (const changed of others.length ? [...others, row] : []) {
          changed.revision += 1;
          changed.linkage_status = 'needs_review';
          changed.document = { ...changed.document, linkage_status: 'needs_review', revision: changed.revision, updated_at: now };
          ops.push({ store: 'revisions', key: revisionKey(changed.id, changed.revision), value: { episode_id: changed.id, revision: changed.revision, saved_at: now, document: changed.document } });
          if (changed !== row) ops.push({ store: 'episodes', key: changed.id, value: changed });
        }
      }
      if (!row.import_ids.includes(importId)) row.import_ids.push(importId);
      ops.push({ store: 'episodes', key: row.id, value: row });
      await this.kv.write(ops);
      return this.decode(row);
    });
  }
  async related(document) {
    return (await this.kv.getAll('episodes')).filter(row => row.id !== document.episode_id && overlaps(row, document))
      .sort((a, b) => a.start_at.localeCompare(b.start_at))
      .map(row => ({ episode_id: row.id, start_at: row.start_at, end_at: row.end_at, episode_type: row.episode_type, linkage_status: row.linkage_status }));
  }
  save(document, expectedRevision) {
    return this.exclusive(async () => {
      const row = await this.kv.get('episodes', document.episode_id);
      if (!row || row.revision !== expectedRevision) throw new Error('Salvarea a eșuat sau revizia s-a schimbat. Redeschide episodul înainte de a salva.');
      const next = { ...row, document, revision: row.revision + 1, linkage_status: document.linkage_status };
      await this.kv.write([
        { store: 'episodes', key: row.id, value: next },
        { store: 'revisions', key: revisionKey(row.id, next.revision), value: { episode_id: row.id, revision: next.revision, saved_at: document.updated_at, document } },
      ]);
      return this.decode(next);
    });
  }
  async list() {
    return (await this.kv.getAll('episodes'))
      .sort((a, b) => a.patient_id.localeCompare(b.patient_id) || a.start_at.localeCompare(b.start_at) || a.id.localeCompare(b.id))
      .map(row => this.decode(row));
  }
  async history(id) {
    return (await this.kv.getAll('revisions')).filter(row => row.episode_id === id).sort((a, b) => b.revision - a.revision)
      .map(({ revision, saved_at, document }) => ({ revision, saved_at, document }));
  }
  delete(id) {
    return this.exclusive(async () => {
      const revisions = (await this.kv.getAll('revisions')).filter(row => row.episode_id === id);
      await this.kv.write([{ store: 'episodes', key: id, delete: true },
        ...revisions.map(row => ({ store: 'revisions', key: revisionKey(id, row.revision), delete: true }))]);
    });
  }
}

export class LocalClassificationStorage {
  constructor(kv) { this.kv = kv; }
  async read(key) { return (await this.kv.get('classifications', key)) ?? null; }
  async write(result) { await this.kv.write([{ store: 'classifications', key: result.cache_key, value: result }]); }
  async writeReview(record) { await this.kv.write([{ store: 'reviews', key: record.review_id, value: record }]); }
}
