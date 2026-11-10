import { episodeFeatures } from './annotation-export.mjs';

const dimensions = { duration_minutes: 60, min_glucose: 50, max_glucose: 100,
  initial_glucose: 50, slope_mean_mg_dl_min: 2, missing_cgm_percentage: 25,
  recorded_bolus_units_pre_240m: 5, recorded_carbs_g_pre_240m: 40 };
const axis = d => d.context.time_axis?.kind || 'DEVICE_LOCAL';
const overlaps = (a, b) => a.patient_id === b.patient_id && axis(a) === axis(b)
  && a.context.window.start_at <= b.context.window.end_at && a.context.window.end_at >= b.context.window.start_at;

// Exclude the target and overlapping context windows: they are not independent examples.
export function selectAnnotationExamples(target, documents, { limit = 3, excludePatients = [] } = {}) {
  const features = episodeFeatures(target);
  return documents.filter(d => d.episode_id !== target.episode_id && d.context_hash !== target.context_hash
    && d.annotation_status === 'reviewed' && d.linkage_status === 'current'
    && d.episode_type === target.episode_type && axis(d) === axis(target)
    && !excludePatients.includes(d.patient_id) && !overlaps(target, d)
    && d.annotations.length && d.annotations.every(row => row.reviewed))
    .map(d => {
      const candidate = episodeFeatures(d);
      const distance = Object.entries(dimensions).reduce((sum, [key, scale]) => {
        const a = features[key], b = candidate[key];
        return sum + (a == null && b == null ? 0 : a == null || b == null ? 1 : Math.min(4, Math.abs(a - b) / scale));
      }, 0);
      return { document: d, distance, features: Object.fromEntries(Object.keys(dimensions).map(k => [k, candidate[k]])) };
    }).sort((a, b) => a.distance - b.distance || a.document.episode_id.localeCompare(b.document.episode_id))
    .slice(0, limit);
}
