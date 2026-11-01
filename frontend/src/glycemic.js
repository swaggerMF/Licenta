import { isAutomaticInsulinTotal, stamp, validGlucose } from './analytics.js';
export const TAXONOMY = ['POST_RECORDED_CARBS_HYPER', 'PERSISTENT_HYPER', 'POST_RECORDED_BOLUS_HYPO', 'HYPER_FOLLOWED_BY_HYPO', 'HYPO_FOLLOWED_BY_HYPER', 'NO_RELEVANT_DOCUMENTED_EVENTS', 'POSSIBLE_CGM_SIGNAL_ANOMALY', 'INSUFFICIENT_DATA'];
export const POLICY = Object.freeze({ low: 70, low2: 54, high: 180, high2: 250, minimumMinutes: 15, maxGapMinutes: 10, beforeMinutes: 240, afterMinutes: 180 });
export const localTime = at => new Date(at).toISOString().slice(0, 19);
export function normalizedObservations(entries) {
  const observations = [];
  const add = (entry, kind, value, unit) => {
    const at = stamp(entry);
    if (Number.isFinite(at) && localTime(at) === `${entry.date}T${entry.time}`) observations.push({ id: `${kind}:${localTime(at)}:${value ?? 'unknown'}`, kind, at: localTime(at), value, unit });
  };
  const readings = new Map();
  for (const entry of entries.filter(e => !e.kind)) {
    const key = `${entry.date}T${entry.time}`;
    const existing = readings.get(key);
    const value = validGlucose(entry) ? entry.bg : null;
    if (!existing) readings.set(key, { ...entry, bg: value });
    else if (existing.bg !== value) existing.bg = null; // Conflicting duplicates are unknown, regardless of order.
  }
  for (const entry of readings.values()) add(entry, 'cgm', entry.bg, 'mg/dL');
  for (const entry of entries) {
    if (isAutomaticInsulinTotal(entry)) continue;
    if (entry.kind === 'meal' && Number.isFinite(entry.carbs) && entry.carbs > 0) add(entry, 'recorded_carbs', entry.carbs, 'g');
    if (entry.kind === 'insulin' && Number.isFinite(entry.units) && entry.units > 0) add(entry, 'delivered_bolus', entry.units, 'U');
  }
  return [...new Map(observations.map(o => [o.id, o])).values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
const ms = o => Date.parse(`${o.at}Z`);
export function detectGlycemicEvents(entries, options = {}) {
  const policy = { ...POLICY, ...options };
  for (const value of Object.values(policy)) if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid detection policy');
  if (!(policy.low2 < policy.low && policy.low < policy.high && policy.high < policy.high2)) throw new Error('Invalid thresholds');
  const events = [], candidates = [], crossings = [];
  let current = null, previous = null;
  function finish(reason, recovery = null) {
    if (!current) return;
    const first = current.points[0], last = current.points.at(-1);
    const duration = (ms(last) - ms(first)) / 60000;
    const values = current.points.map(p => p.value), min = Math.min(...values), max = Math.max(...values);
    const extreme = current.points.find(p => p.value === (current.type === 'HYPO' ? min : max));
    const event = {
      event_id: `episode-${current.type}-${first.at}`, patient_or_dataset_id: 'local-dataset', type: current.type,
      start_at: first.at, end_at: last.at, recovery_at: recovery?.at ?? null,
      timezone: 'device-local-unknown', glucose_unit: 'mg/dL', min_glucose: min, max_glucose: max,
      peak_or_nadir_at: extreme.at, duration_minutes: duration,
      level: current.type === 'HYPO' ? (min < policy.low2 ? 2 : 1) : (max > policy.high2 ? 2 : 1),
      status: duration >= policy.minimumMinutes ? 'CONFIRMED_BY_RULE' : 'CANDIDATE', source_ids: current.points.map(p => p.id),
      data_quality: { onset_observed: current.onsetObserved, recovery_observed: Boolean(recovery), end_reason: reason, timezone_known: false },
    };
    (event.status === 'CONFIRMED_BY_RULE' ? events : candidates).push(event);
    current = null;
  }
  for (const point of normalizedObservations(entries).filter(o => o.kind === 'cgm')) {
    const gap = previous && ms(point) - ms(previous) > policy.maxGapMinutes * 60000;
    if (gap) finish('unknown_gap');
    if (point.value === null) { finish('missing_reading'); previous = point; continue; }
    const type = point.value < policy.low ? 'HYPO' : point.value > policy.high ? 'HYPER' : null;
    if (current && current.type !== type) finish('threshold_recovery', point);
    if (type) {
      if (!current) {
        const onsetObserved = Boolean(previous && previous.value !== null && !gap);
        crossings.push({ source_id: point.id, at: point.at, type, onset_observed: onsetObserved });
        current = { type, points: [], onsetObserved };
      }
      current.points.push(point);
    }
    previous = point;
  }
  finish('end_of_data');
  return { events, candidates, crossings, policy };
}
export function eventDays(event) {
  const days = [];
  for (let at = Date.parse(`${event.start_at.slice(0, 10)}T00:00:00Z`); at <= Date.parse(`${event.end_at.slice(0, 10)}T00:00:00Z`); at += 86400000) days.push(localTime(at).slice(0, 10));
  return days;
}
export const observationStatement = o => `${o.at}: ${o.kind} = ${o.value === null ? 'unknown' : o.value} ${o.unit}`;
export function extractEventContext(entries, event, options = {}) {
  const policy = { ...POLICY, ...options };
  const start = Date.parse(`${event.start_at}Z`) - policy.beforeMinutes * 60000;
  const end = Date.parse(`${event.end_at}Z`) + policy.afterMinutes * 60000;
  const observations = normalizedObservations(entries).filter(o => ms(o) >= start && ms(o) <= end);
  const cgm = observations.filter(o => o.kind === 'cgm'), unknown = [];
  let previous = start;
  for (const point of cgm) {
    const at = ms(point);
    if (at - previous > policy.maxGapMinutes * 60000) unknown.push({ start_at: localTime(previous), end_at: point.at, reason: 'unobserved_interval' });
    if (point.value === null) unknown.push({ start_at: point.at, end_at: point.at, reason: 'missing_cgm' });
    previous = at;
  }
  if (end - previous > policy.maxGapMinutes * 60000) unknown.push({ start_at: localTime(previous), end_at: localTime(end), reason: 'unobserved_interval' });
  const before = cgm.filter(o => o.at < event.start_at), during = cgm.filter(o => event.source_ids.includes(o.id));
  const slope = points => points.length < 2 || points.some((p, i) => p.value === null || (i > 0 && ms(p) - ms(points[i - 1]) > policy.maxGapMinutes * 60000)) ? null : (points.at(-1).value - points[0].value) / ((ms(points.at(-1)) - ms(points[0])) / 60000);
  return {
    event_id: event.event_id, event, window: { start_at: localTime(start), end_at: localTime(end) },
    observations: observations.map(o => ({ ...o, statement: observationStatement(o) })), glucose_points: cgm, isig_points: null,
    trajectory: { pre_event_mg_dl_per_minute: slope(before), in_event_mg_dl_per_minute: slope(during) },
    data_availability: { cgm: cgm.some(o => o.value !== null), cgm_window_complete: unknown.length === 0,
      recorded_boluses: observations.some(o => o.kind === 'delivered_bolus'), recorded_carbs: observations.some(o => o.kind === 'recorded_carbs'),
      treatment_window_complete: false, actual_meal_start: false, smartguard_timestamped_delivery: false, isig: false, iob: false },
    missing_fields: ['treatment_coverage', 'actual_meal_start', 'smartguard_timestamped_delivery', 'isig', 'validated_iob', 'timezone_offset'], unknown_intervals: unknown,
  };
}
export function deterministicLabels(context) {
  const { event, observations, data_availability: availability } = context, labels = [];
  const preceding = kind => observations.some(o => o.kind === kind && o.at <= event.start_at);
  if (event.type === 'HYPER' && preceding('recorded_carbs')) labels.push('POST_RECORDED_CARBS_HYPER');
  if (event.type === 'HYPO' && preceding('delivered_bolus')) labels.push('POST_RECORDED_BOLUS_HYPO');
  if (event.type === 'HYPER' && event.duration_minutes >= 120) labels.push('PERSISTENT_HYPER');
  // CGM coverage does not establish pump coverage.
  if (!availability.cgm_window_complete || !availability.treatment_window_complete) labels.push('INSUFFICIENT_DATA');
  return labels;
}
