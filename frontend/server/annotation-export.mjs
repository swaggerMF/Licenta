const minute = at => Date.parse(`${at}Z`) / 60000;
const round = value => Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null;
export function episodeFeatures(document) {
  const { context } = document, { event, observations } = context;
  const start = minute(event.start_at), end = minute(event.end_at);
  const points = observations.filter(o => o.kind === 'cgm' && minute(o.at) >= start && minute(o.at) <= end);
  const values = points.filter(o => Number.isFinite(o.value));
  const slopes = []; let above = 0, below = 0, knownMinutes = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dt = minute(b.at) - minute(a.at);
    if (a.value === null || b.value === null || dt <= 0 || dt > 10) continue;
    slopes.push((b.value - a.value) / dt); knownMinutes += dt;
    // Linear interpolation between consecutive valid samples, never across gaps >10 min.
    const fractionAbove = threshold => {
      if (a.value === b.value) return a.value > threshold ? 1 : 0;
      const lo = Math.min(a.value, b.value), hi = Math.max(a.value, b.value);
      return Math.max(0, Math.min(1, (hi - threshold) / (hi - lo)));
    };
    above += dt * fractionAbove(180);
    below += dt * (a.value === b.value ? (a.value < 70 ? 1 : 0) : 1 - fractionAbove(70));
  }
  const preceding = (kind, window) => observations.filter(o => o.kind === kind && minute(o.at) <= start && minute(o.at) >= start - window);
  const boluses = preceding('delivered_bolus', 240), carbs = preceding('recorded_carbs', 240);
  const duration = end - start;
  return {
    episode_id: document.episode_id, patient_id: document.patient_id, source_dataset_id: document.source_dataset_id,
    time_axis: context.time_axis?.kind || 'DEVICE_LOCAL', study_start_day: context.study_range?.start.day ?? null, study_end_day: context.study_range?.end.day ?? null,
    split_group: document.patient_id, schema_version: document.schema_version, episode_type: event.type,
    initial_glucose: points[0]?.value ?? null, min_glucose: values.length ? Math.min(...values.map(o => o.value)) : null,
    max_glucose: values.length ? Math.max(...values.map(o => o.value)) : null, duration_minutes: duration,
    slope_mean_mg_dl_min: slopes.length ? round(slopes.reduce((a, b) => a + b, 0) / slopes.length) : null,
    slope_min_mg_dl_min: slopes.length ? round(Math.min(...slopes)) : null, slope_max_mg_dl_min: slopes.length ? round(Math.max(...slopes)) : null,
    observed_minutes_above_180: knownMinutes ? round(above) : null, observed_minutes_below_70: knownMinutes ? round(below) : null,
    cgm_observed_interval_minutes: round(knownMinutes), missing_cgm_percentage: duration > 0 ? round(100 * (1 - knownMinutes / duration)) : null,
    recorded_bolus_count_pre_60m: preceding('delivered_bolus', 60).length || null,
    recorded_bolus_count_pre_240m: boluses.length || null,
    recorded_bolus_units_pre_240m: boluses.length ? round(boluses.reduce((sum, o) => sum + o.value, 0)) : null,
    recorded_carbs_g_pre_240m: carbs.length ? round(carbs.reduce((sum, o) => sum + o.value, 0)) : null,
    minutes_since_last_recorded_bolus_within_240m: boluses.length ? round(start - minute(boluses.at(-1).at)) : null,
    minutes_since_last_recorded_carbs_within_240m: carbs.length ? round(start - minute(carbs.at(-1).at)) : null,
    ...Object.fromEntries(Object.entries(context.data_availability).map(([key, value]) => [`available_${key}`, value])),
    annotation_status: document.annotation_status, linkage_status: document.linkage_status,
  };
}
const safeCell = value => {
  let text = value == null ? '' : String(value);
  // Spreadsheet formula defense for text, without changing negative numerical features.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};
function csv(rows, columns) { return columns.join(',') + '\n' + rows.map(row => columns.map(key => safeCell(row[key])).join(',')).join('\n'); }
export function exportAnnotations(documents) {
  const labels = [], weak = [];
  const episodes = documents.map(document => {
    const eligible = document.annotation_status === 'reviewed' && document.linkage_status === 'current';
    for (const row of document.annotations) {
      const value = { episode_id: document.episode_id, patient_id: document.patient_id, source_dataset_id: document.source_dataset_id, split_group: document.patient_id,
        ...row, review_status: row.reviewed ? 'reviewed' : 'unreviewed', episode_review_status: document.annotation_status, linkage_status: document.linkage_status };
      (eligible && row.reviewed ? labels : weak).push(value);
    }
    for (const batch of document.suggestions) for (const row of batch.annotations) weak.push({ episode_id: document.episode_id, patient_id: document.patient_id,
      source_dataset_id: document.source_dataset_id, split_group: document.patient_id, ...row, review_status: 'unreviewed_suggestion', model_id: batch.model_id, prompt_version: batch.prompt_version });
    return { ...document, split_group: document.patient_id,
      training_labels: eligible ? document.annotations.filter(row => row.reviewed) : [],
      recorded_observations: document.context.observations,
      missing_data: { fields: document.context.missing_fields, intervals: document.context.unknown_intervals },
      sensitivity: 'SENSITIVE_HEALTH_DATA_LOCAL_EXPORT', feature_definition_version: '1.0' };
  });
  const columns = ['episode_id','patient_id','source_dataset_id','split_group','label','category','source','certainty','causal_status','review_status','episode_review_status','linkage_status'];
  const features = documents.map(episodeFeatures);
  return { sensitivity: 'SENSITIVE_HEALTH_DATA_LOCAL_EXPORT', files: [
    { name: 'episodes.jsonl', type: 'application/x-ndjson', content: episodes.map(value => JSON.stringify(value)).join('\n') + (episodes.length ? '\n' : '') },
    { name: 'annotations.csv', type: 'text/csv', content: csv(labels, columns) },
    { name: 'weak_labels.csv', type: 'text/csv', content: csv(weak, [...columns, 'model_id', 'prompt_version']) },
    { name: 'features.csv', type: 'text/csv', content: csv(features, features.length ? Object.keys(features[0]) : ['episode_id','patient_id','split_group']) },
    { name: 'README-sensitive-data.txt', type: 'text/plain', content: 'Sensitive health information. Keep local and protect access.\nSchema/features version 1.0. Split by patient_id across all datasets; never randomly split overlapping episodes/windows. Establish consistent patient pseudonyms before collection. Unknown identities must not be treated as distinct patients.\nannotations.csv includes only explicitly reviewed labels of reviewed episodes with current linkage. Machine suggestions and draft/changed labels are in weak_labels.csv; never use these as ground truth. episodes.jsonl preserves full context, explanations, suggestion provenance and separate training_labels.\nFeatures use a 240-minute preceding window and device-local times (timezone unknown). REPLACE_BG contexts use a synthetic 2000-01-01 computational origin; study_range and source_rows preserve actual relative study days. These are not real calendar dates. Raw CarbInput has unknown units and is not counted as grams; extended bolus components are not treated as instantaneous insulin delivery. Time above/below thresholds uses linear interpolation only between valid adjacent points <=10 minutes apart. Missing CGM percent is unobserved interval duration divided by episode duration. Absent pump records produce null counts/sums, never proof of zero delivery. Observed pump sums are not total insulin delivery.\nRevisions are retained in SQLite; deleting an episode removes its revisions and import links. Previously downloaded exports/backups must be deleted separately.\n' },
  ] };
}
