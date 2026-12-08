import { episodeFeatures } from './annotation-export.mjs';
import { episodeTimeline, relevantSignals, SIGNAL_CODES } from '../src/episode-timeline.js';
// Retrospective curve descriptors, never estimates of the actual meal time.
const minute = at => Date.parse(`${at}Z`) / 60000;
const finite = value => Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 10000) / 10000 : null;

export function preBolusFeatures(document) {
  const { event, observations } = document.context;
  const onset = minute(event.start_at), end = minute(event.end_at);
  // Fixed, label-independent anchor: closest immediate bolus to onset in [-120,+60] min.
  // Extended components and basal rates are not instantaneous boluses.
  const anchor = observations.filter(o => o.kind === 'delivered_bolus' && finite(o.value) && o.value > 0
    && minute(o.at) >= onset - 120 && minute(o.at) <= Math.min(end, onset + 60))
    .sort((a, b) => Math.abs(minute(a.at) - onset) - Math.abs(minute(b.at) - onset) || a.at.localeCompare(b.at))[0];
  const result = { bolus_anchor_offset_minutes: null, bolus_anchor_units: null, glucose_before_bolus: null };
  for (const window of [30, 60]) for (const name of ['delta', 'slope', 'coverage', 'rising_fraction']) {
    result[`pre_bolus_${name}_${window}m`] = null;
  }
  if (!anchor) return result;
  const at = minute(anchor.at);
  result.bolus_anchor_offset_minutes = round(at - onset);
  result.bolus_anchor_units = anchor.value;
  // Conflicting values at one timestamp are unknown, rather than arbitrarily selected.
  const byTime = new Map();
  for (const o of observations.filter(o => o.kind === 'cgm' && minute(o.at) <= at)) {
    const t = minute(o.at), value = finite(o.value) ? o.value : null;
    if (!finite(t)) continue;
    byTime.set(t, byTime.has(t) && byTime.get(t) !== value ? null : value);
  }
  const points = [...byTime].sort((a, b) => a[0] - b[0]);
  const latest = points.at(-1);
  if (latest && at - latest[0] <= 10) result.glucose_before_bolus = latest[1];
  for (const window of [30, 60]) {
    const samples = points.filter(([t]) => t >= at - window);
    let observed = 0, rising = 0, gap = false;
    for (let i = 1; i < samples.length; i++) {
      const [ta, a] = samples[i - 1], [tb, b] = samples[i], dt = tb - ta;
      if (!finite(a) || !finite(b) || dt > 10) { gap = true; continue; }
      observed += dt;
      if (b > a) rising += dt;
    }
    result[`pre_bolus_coverage_${window}m`] = round(observed / window);
    const valid = samples.filter(([, value]) => finite(value));
    // No interpolation across missing intervals or use of CGM recorded after the bolus.
    if (gap || observed / window < .8 || valid.length < 3 || at - valid.at(-1)[0] > 10) continue;
    const times = valid.map(([t]) => t - at), values = valid.map(([, v]) => v);
    const meanT = times.reduce((a, b) => a + b, 0) / times.length;
    const meanV = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = times.reduce((sum, t) => sum + (t - meanT) ** 2, 0);
    result[`pre_bolus_delta_${window}m`] = round(values.at(-1) - values[0]);
    result[`pre_bolus_slope_${window}m`] = round(times.reduce((sum, t, i) => sum + (t - meanT) * (values[i] - meanV), 0) / variance);
    result[`pre_bolus_rising_fraction_${window}m`] = round(rising / observed);
  }
  return result;
}

export function bolusCurveFeatures(document) {
  const result = preBolusFeatures(document);
  const keys = ['post_bolus_coverage_240m', 'post_bolus_peak_rise_120m', 'post_bolus_time_to_peak_120m',
    'post_bolus_max_rise_slope_120m', 'post_bolus_return_within_30_240m', 'post_bolus_time_to_return_240m',
    'post_bolus_end_delta_240m', 'post_bolus_hypo_observed_240m', 'post_bolus_additional_bolus_count_240m',
    'post_bolus_recorded_carbs_count_240m'];
  for (const key of keys) result[key] = null;
  if (result.bolus_anchor_offset_minutes === null) return result;
  const { observations, event } = document.context;
  const anchor = minute(event.start_at) + result.bolus_anchor_offset_minutes;
  const base = result.glucose_before_bolus;
  const byTime = new Map();
  for (const o of observations.filter(o => o.kind === 'cgm')) {
    const t = minute(o.at), value = finite(o.value) ? o.value : null;
    if (t < anchor || t > anchor + 240 || !finite(t)) continue;
    byTime.set(t, byTime.has(t) && byTime.get(t) !== value ? null : value);
  }
  const points = [...byTime].sort((a, b) => a[0] - b[0]);
  let observed = 0, earlyObserved = 0, maxSlope = null;
  for (let i = 1; i < points.length; i++) {
    const [ta, a] = points[i - 1], [tb, b] = points[i], dt = tb - ta;
    if (!finite(a) || !finite(b) || dt > 10) continue;
    observed += dt;
    if (tb <= anchor + 120) {
      earlyObserved += dt;
      maxSlope = Math.max(maxSlope ?? -Infinity, (b - a) / dt);
    }
  }
  result.post_bolus_coverage_240m = round(observed / 240);
  const covered = observed / 240 >= .9 && points.length && points.at(-1)[0] >= anchor + 230;
  result.post_bolus_hypo_observed_240m = points.some(([, v]) => finite(v) && v < 70) ? 1 : covered ? 0 : null;
  const subsequent = kind => observations.filter(o => kind.includes(o.kind) && minute(o.at) > anchor && minute(o.at) <= anchor + 240).length;
  // A missing record does not establish that no treatment was administered.
  result.post_bolus_additional_bolus_count_240m = subsequent(['delivered_bolus']) || null;
  result.post_bolus_recorded_carbs_count_240m = subsequent(['recorded_carbs', 'recorded_carbs_raw']) || null;
  if (!finite(base)) return result;
  const last = points.at(-1);
  if (last && last[0] >= anchor + 230 && finite(last[1])) result.post_bolus_end_delta_240m = round(last[1] - base);
  const early = points.filter(([t, v]) => t <= anchor + 120 && finite(v));
  if (earlyObserved / 120 < .8 || !early.length) return result;
  const peak = early.reduce((best, point) => point[1] > best[1] ? point : best);
  result.post_bolus_peak_rise_120m = round(peak[1] - base);
  result.post_bolus_time_to_peak_120m = round(peak[0] - anchor);
  result.post_bolus_max_rise_slope_120m = round(maxSlope);
  // A return requires an excursion above the band, followed by >=15 contiguous
  // observed minutes inside ±30 mg/dL. This is a shape descriptor, not dose adequacy.
  if (peak[1] - base <= 30) return result;
  let bandStart = null, previous = null;
  for (const [t, value] of points.filter(([t]) => t > peak[0])) {
    if (!finite(value) || Math.abs(value - base) > 30) { bandStart = null; previous = null; continue; }
    if (previous === null || t - previous > 10) bandStart = t;
    previous = t;
    if (t - bandStart >= 15) {
      result.post_bolus_return_within_30_240m = 1;
      result.post_bolus_time_to_return_240m = round(bandStart - anchor);
      break;
    }
  }
  if (result.post_bolus_return_within_30_240m === null && covered) result.post_bolus_return_within_30_240m = 0;
  return result;
}

// Rule signals (episode-timeline.js) as 0/1 inputs: the classifier learns from the reviewed
// labels how much each rule counts and how rules combine, instead of trusting hand-set thresholds.
export const SIGNAL_FEATURES = SIGNAL_CODES.map(code => `signal_${code.toLowerCase()}`);
export function signalFeatures(document) {
  let codes;
  try { codes = new Set(relevantSignals(episodeTimeline(document.context)).map(row => row.code)); }
  catch { return Object.fromEntries(SIGNAL_FEATURES.map(name => [name, null])); }
  return Object.fromEntries(SIGNAL_CODES.map((code, i) => [SIGNAL_FEATURES[i], codes.has(code) ? 1 : 0]));
}

// Every input the classifier can use; the model picks its own subset by name (model.features).
export function classifierFeatures(document) {
  return { ...episodeFeatures(document), ...bolusCurveFeatures(document), ...signalFeatures(document) };
}
