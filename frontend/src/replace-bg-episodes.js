import { detectGlycemicEvents, extractEventContext, POLICY } from './glycemic.js';
// Computational axis only. The dataset contains relative days, never these calendar dates.
const ORIGIN = Date.UTC(2000, 0, 1);
export function studyDate(day) {
  if (!Number.isSafeInteger(day) || Math.abs(day) > 100000) throw new Error('Zi de studiu invalidă.');
  return new Date(ORIGIN + day * 86400000).toISOString().slice(0, 10);
}
export function studyTime(at) {
  const value = Date.parse(`${at}Z`);
  return { day: Math.floor((value - ORIGIN) / 86400000), time: at.slice(11, 19) };
}
export function studyLabel(at) { const value = studyTime(at); return `Ziua ${value.day}, ${value.time}`; }
export function replaceBgGlucoseEntries(rows) {
  return rows.map(row => ({ date: studyDate(row.day), time: row.time, bg: row.bg, event: row.event || 'NONE' }));
}
export function replaceBgEpisodes(rows) { return detectGlycemicEvents(replaceBgGlucoseEntries(rows)).events; }
export function replaceBgEpisodeContext(rows, participant, eventId) {
  if (!Array.isArray(rows) || rows.length > 100000 || rows.some(row => !row || row.participant !== participant
    || !Number.isSafeInteger(row.day) || Math.abs(row.day) > 100000 || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(row.time || '')
    || !['meal','bolus','basal',undefined].includes(row.kind)
    || [row.bg,row.units,row.normal,row.extended,row.carbs,row.rate,row.durationMs].some(value => value != null && (!Number.isFinite(value) || value < 0)))) throw new Error('Observații Replace-BG invalide sau participanți amestecați.');
  const entries = replaceBgGlucoseEntries(rows.filter(row => !row.kind));
  for (const row of rows.filter(row => row.kind === 'bolus')) {
    // Only the immediate recorded component belongs on the instantaneous bolus axis.
    const units = row.type?.toLowerCase() === 'injected' ? row.units : row.normal;
    if (units > 0) entries.push({ date: studyDate(row.day), time: row.time, kind: 'insulin', units });
  }
  const event = detectGlycemicEvents(entries).events.find(value => value.event_id === eventId);
  if (!event) throw new Error('Episod Replace-BG confirmat negăsit.');
  const context = extractEventContext(entries, event);
  const inWindow = row => {
    const at = `${studyDate(row.day)}T${row.time}`;
    return at >= context.window.start_at && at <= context.window.end_at;
  };
  const sourceRows = rows.filter(inWindow).sort((a,b) => a.day-b.day || a.time.localeCompare(b.time) || String(a.recordId).localeCompare(String(b.recordId)));
  const extra = sourceRows.filter(row => row.kind).map(row => {
    const at = `${studyDate(row.day)}T${row.time}`;
    const kind = row.kind === 'meal' ? 'recorded_carbs_raw' : row.kind === 'basal' ? 'basal_rate' : 'recorded_bolus_components';
    const value = row.kind === 'meal' ? row.carbs : row.kind === 'basal' ? row.rate : row.units;
    const unit = row.kind === 'meal' ? 'source-unit-unknown' : row.kind === 'basal' ? 'U/hour' : 'U-components';
    return { id: `replace-bg:${row.kind}:${row.recordId}:${at}`, kind, at, value: value ?? null, unit,
      statement: `${studyLabel(at)}: ${kind} = ${value ?? 'unknown'} ${unit}`, source_record: row };
  });
  context.observations = [...context.observations.map(row => ({ ...row, study_day: studyTime(row.at).day,
    statement: `${studyLabel(row.at)}: ${row.kind} = ${row.value ?? 'unknown'} ${row.unit}` })), ...extra].sort((a,b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  context.time_axis = { kind: 'STUDY_RELATIVE', computational_origin: '2000-01-01', warning: 'Synthetic dates are numerical coordinates only, not actual calendar dates.' };
  context.source_format = 'REPLACE_BG'; context.source_rows = sourceRows;
  context.study_range = { start: studyTime(event.start_at), end: studyTime(event.end_at) };
  context.event.timezone = 'study-relative-device-time';
  context.data_availability.recorded_carbs_raw = extra.some(row => row.kind === 'recorded_carbs_raw');
  context.data_availability.basal_records = extra.some(row => row.kind === 'basal_rate');
  context.missing_fields = [...context.missing_fields, 'carbohydrate_source_unit', 'extended_bolus_delivery_timeline'];
  return { context, policy: POLICY };
}
