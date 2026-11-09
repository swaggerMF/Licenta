import { replaceBgEpisodes, replaceBgEpisodeContext, studyTime } from './replace-bg-episodes.js';
import { replaceBgLines, replaceBgSchema, parseReplaceBgRow } from './replace-bg.js';
let sources = new Map();
let participantCache = null;
async function readRows(source, participant, days) {
  const rows = [];
  if (!source) return rows;
  for (const day of days) for (const [start, end] of source.index.get(participant)?.get(day)?.ranges || []) {
    for await (const { line } of replaceBgLines(source.file, start, end)) {
      const row = parseReplaceBgRow(line, source.schema);
      if (row) rows.push(row);
    }
  }
  return rows;
}
async function patientEpisodes(participant) {
  if (participantCache?.participant === participant) return participantCache;
  const source = sources.get('cgm');
  const rows = await readRows(source, participant, [...source?.index.get(participant)?.keys() || []]);
  const value = { participant, rows, episodes: replaceBgEpisodes(rows) };
  if (source === sources.get('cgm')) participantCache = value;
  return value;
}
const compare = (a, b) => a.minute - b.minute || a.recordId.localeCompare(b.recordId, undefined, { numeric: true });
async function indexFile(file, progress) {
  let schema;
  const index = new Map();
  let accepted = 0, skipped = 0, missing = 0, lastProgress = 0;
  for await (const part of replaceBgLines(file)) {
    if (!schema) { schema = replaceBgSchema(part.line.replace(/^ï»¿/, '')); continue; }
    const row = parseReplaceBgRow(part.line, schema);
    if (!row) { if (part.line.trim()) skipped++; }
    else {
      accepted++; if (schema.type === 'cgm' && row.bg === null) missing++;
      if (!index.has(row.participant)) index.set(row.participant, new Map());
      const days = index.get(row.participant);
      if (!days.has(row.day)) days.set(row.day, { count: 0, glucoseCount: 0, ranges: [] });
      const day = days.get(row.day); day.count++;
      if (schema.type === 'cgm' && row.bg !== null) day.glucoseCount++;
      const last = day.ranges.at(-1);
      if (last && last[1] === part.start) last[1] = part.end;
      else day.ranges.push([part.start, part.end]);
    }
    if (part.end - lastProgress > 8 * 1024 * 1024) { progress(part.end); lastProgress = part.end; }
  }
  if (!schema) throw new Error('Fișierul este gol.');
  return { file, schema, index, accepted, skipped, missing };
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'index') {
      const files = data.files || [data.file];
      const next = new Map(sources), types = new Set();
      const total = files.reduce((sum, file) => sum + file.size, 0);
      let done = 0;
      for (const file of files) {
        const progress = bytes => self.postMessage({ type: 'progress', progress: total ? (done + bytes) / total : 0, filename: file.name });
        progress(0);
        const source = await indexFile(file, progress);
        if (types.has(source.schema.type)) throw new Error('Selectează un singur fișier pentru fiecare tabel.');
        types.add(source.schema.type); next.set(source.schema.type, source); done += file.size;
      }
      const participants = new Map();
      let accepted = 0, skipped = 0, missing = 0;
      for (const source of next.values()) {
        accepted += source.accepted; skipped += source.skipped; missing += source.missing;
        for (const [id, days] of source.index) {
          if (!participants.has(id)) participants.set(id, new Map());
          for (const [day, info] of days) {
            const combined = participants.get(id).get(day) || { count: 0, glucoseCount: 0, treatmentCount: 0 };
            combined.count += info.count;
            combined.glucoseCount += info.glucoseCount;
            if (source.schema.type !== 'cgm') combined.treatmentCount += info.count;
            participants.get(id).set(day, combined);
          }
        }
      }
      if (!accepted) throw new Error('Fișierele nu conțin înregistrări valide.');
      sources = next; participantCache = null; // Commit only after every file validates; failed additions preserve the dataset.
      self.postMessage({ type: 'indexed', accepted, skipped, missing,
        sources: [...sources].map(([kind, source]) => ({ kind, name: source.file.name || kind, accepted: source.accepted, skipped: source.skipped })),
        participants: [...participants].map(([id, days]) => ({ id, days: [...days].map(([day, info]) => ({ day, ...info })).sort((a, b) => a.day - b.day) })).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })) });
    } else if (data.type === 'episode-context') {
      const patient = await patientEpisodes(data.participant);
      const event = patient.episodes.find(row => row.event_id === data.eventId);
      if (!event) throw new Error('Episod indisponibil.');
      const start = Date.parse(`${event.start_at}Z`) - 240 * 60000;
      const end = Date.parse(`${event.end_at}Z`) + 180 * 60000;
      const first = studyTime(new Date(start).toISOString().slice(0,19)).day;
      const last = studyTime(new Date(end).toISOString().slice(0,19)).day;
      const days = Array.from({length: last-first+1}, (_,i) => first+i);
      const rows = patient.rows.filter(row => row.day >= first && row.day <= last);
      for (const [kind, source] of sources) if (kind !== 'cgm') rows.push(...await readRows(source, data.participant, days));
      // Retain full boundary days for reproducible detector boundaries; context extraction trims the snapshot.
      const { context } = replaceBgEpisodeContext(rows, data.participant, data.eventId);
      self.postMessage({ type: 'episode-context', requestId: data.requestId, rows, context, eventId: data.eventId });
    } else if (data.type === 'day') {
      const entries = [], treatments = [];
      for (const source of sources.values()) {
        for (const [start, end] of source.index.get(data.participant)?.get(data.day)?.ranges || []) {
          for await (const { line } of replaceBgLines(source.file, start, end)) {
            const row = parseReplaceBgRow(line, source.schema);
            if (row) (row.kind ? treatments : entries).push(row);
          }
        }
      }
      entries.sort(compare); treatments.sort(compare);
      const seen = new Set(); let duplicates = 0;
      const unique = entries.filter(row => {
        const key = `${row.time}|${row.bg}`;
        if (seen.has(key)) { duplicates++; return false; }
        seen.add(key); return true;
      });
      // Do not collapse distinct doses merely because they share a timestamp/value.
      const treatmentSeen = new Set(); let treatmentDuplicates = 0;
      const uniqueTreatments = treatments.filter(row => {
        const key = JSON.stringify([row.kind, row.raw]);
        if (treatmentSeen.has(key)) { treatmentDuplicates++; return false; }
        treatmentSeen.add(key); return true;
      });
      const times = new Set(); let conflicts = 0;
      for (const row of unique) { if (times.has(row.time)) conflicts++; times.add(row.time); }
      const patient = await patientEpisodes(data.participant);
      const episodes = patient.episodes.filter(event => studyTime(event.start_at).day <= data.day && studyTime(event.end_at).day >= data.day);
      self.postMessage({ type: 'day', requestId: data.requestId, entries: unique, treatments: uniqueTreatments, treatmentDuplicates, duplicates, conflicts, episodes });
    }
  } catch (error) { self.postMessage({ type: 'error', message: error.message, requestId: data.requestId }); }
};
