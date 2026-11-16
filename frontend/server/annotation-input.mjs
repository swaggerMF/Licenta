import { episodeFeatures } from './annotation-export.mjs';

// The stored context remains intact. Summarize every CGM sample in fixed bins,
// and expose a bounded evidence subset with explicit omission counts.
export function compactAnnotationContext(document) {
  const { context } = document;
  const start = Date.parse(`${context.event.start_at}Z`);
  const relative = o => Math.round((Date.parse(`${o.at}Z`) - start) / 60000);
  const cgm = context.observations.filter(o => o.kind === 'cgm');
  const valid = cgm.filter(o => Number.isFinite(o.value)).sort((a, b) => a.at.localeCompare(b.at));
  const endMinute = relative({ at: context.event.end_at });
  const episodePoints = valid.filter(o => relative(o) >= 0 && relative(o) <= endMinute);
  const atBoundary = at => at ? valid.find(o => o.at === at) : null;
  const recovery = atBoundary(context.event.recovery_at);
  const onset = atBoundary(context.event.start_at);
  const end = atBoundary(context.event.end_at);
  const turningPoint = atBoundary(context.event.peak_or_nadir_at);
  const sampledIndices = new Set(Array.from({ length: Math.min(12, episodePoints.length) }, (_, n) =>
    Math.round(n * (episodePoints.length - 1) / Math.max(1, Math.min(12, episodePoints.length) - 1))));
  const duration = (Date.parse(`${context.window.end_at}Z`) - Date.parse(`${context.window.start_at}Z`)) / 60000;
  const binMinutes = Math.max(30, Math.ceil(duration / 12));
  const bins = new Map();
  for (const o of cgm) {
    const key = Math.floor(relative(o) / binMinutes) * binMinutes;
    const bin = bins.get(key) || { from_min: key, count: 0, missing_samples: 0, min: null, max: null, sum: 0 };
    if (Number.isFinite(o.value)) {
      bin.count++; bin.sum += o.value;
      bin.min = bin.min === null ? o.value : Math.min(bin.min, o.value);
      bin.max = bin.max === null ? o.value : Math.max(bin.max, o.value);
    } else bin.missing_samples++;
    bins.set(key, bin);
  }
  const evidence = new Map();
  const add = o => { if (o) evidence.set(o.id, o); };
  // Boundary samples are essential: window-wide extrema may belong to other episodes.
  [onset, turningPoint, end, recovery].forEach(add);
  add(valid[0]); add(valid.at(-1));
  add(valid.reduce((a, b) => !a || b.value < a.value ? b : a, null));
  add(valid.reduce((a, b) => !a || b.value > a.value ? b : a, null));
  add(valid.reduce((a, b) => !a || Math.abs(relative(b)) < Math.abs(relative(a)) ? b : a, null));
  const treatments = context.observations.filter(o => o.kind !== 'cgm');
  treatments.sort((a, b) => Math.abs(relative(a)) - Math.abs(relative(b)) || a.id.localeCompare(b.id));
  treatments.slice(0, 8).forEach(add);
  const f = episodeFeatures(document);
  const keys = ['episode_type', 'duration_minutes', 'initial_glucose', 'min_glucose', 'max_glucose',
    'slope_mean_mg_dl_min', 'observed_minutes_above_180', 'observed_minutes_below_70', 'missing_cgm_percentage',
    'recorded_bolus_units_pre_240m', 'recorded_carbs_g_pre_240m', 'minutes_since_last_recorded_bolus_within_240m'];
  return {
    time_basis: 'minutes relative to episode onset; not calendar dates',
    features: Object.fromEntries(keys.map(key => [key, f[key]])),
    episode: {
      start_minute: 0, end_minute: endMinute,
      recovery_minute: context.event.recovery_at ? relative({ at: context.event.recovery_at }) : null,
      onset_observed: context.event.data_quality?.onset_observed ?? null,
      recovery_observed: context.event.data_quality?.recovery_observed ?? null,
      end_reason: context.event.data_quality?.end_reason ?? null,
      // These are exact recorded samples, never interpolated recovery values.
      start_glucose: onset?.value ?? null, end_glucose: end?.value ?? null,
      recovery_glucose: recovery?.value ?? null,
    },
    // Preserve the target shape independently of bins spanning the full context window.
    // At most 12 original samples, including both ends; gaps remain gaps.
    episode_glucose: episodePoints.filter((o, i) => sampledIndices.has(i))
      .map(o => ({ minute: relative(o), value: o.value })),
    bin_minutes: binMinutes,
    glucose_bins: [...bins.values()].sort((a, b) => a.from_min - b.from_min).map(({ sum, ...bin }) => ({ ...bin, mean: bin.count ? Math.round(sum / bin.count) : null })),
    observations: [...evidence.values()].map(({ id, kind, value, unit, at }) => ({ id, kind, value, unit, minute: relative({ at }) })),
    evidence_subset: true, omitted_treatment_records: Math.max(0, treatments.length - 8),
    missing_fields: context.missing_fields, data_availability: context.data_availability,
    missing_intervals_count: context.unknown_intervals.length,
  };
}
