// Scores one episode with a model.json written by frontend/ml (version 1 or 2).
// Mirrors classifier.py `transform`/`predict` exactly; no training happens here.
const sigmoid = value => 1 / (1 + Math.exp(-Math.min(40, Math.max(-40, value))));

function scoreLinear(model, features, names) {
  const { median, mean, scale } = model.preprocessing;
  const raw = names.map(name => (Number.isFinite(features[name]) ? features[name] : null));
  const z = [1, ...raw.map((value, j) => ((value ?? median[j]) - mean[j]) / scale[j]), ...raw.map(value => (value === null ? 1 : 0))];
  const columns = model.weights[0].length;
  return Array.from({ length: columns }, (_, k) => {
    if (model.constants[k] !== null) return model.constants[k];
    return sigmoid(z.reduce((sum, value, i) => sum + value * model.weights[i][k], 0));
  });
}

export function scoreEpisode(model, features) {
  const probabilities = Object.fromEntries(model.labels.map(label => [label, 0]));
  if (model.version === 2) {
    const sub = model.submodels[features.episode_type];
    if (sub) scoreLinear(sub, features, model.features).forEach((p, k) => { probabilities[sub.labels[k]] = p; });
  } else {
    scoreLinear(model, features, model.features).forEach((p, k) => { probabilities[model.labels[k]] = p; });
  }
  return probabilities;
}

// Never co-assigned in the reviewed labels (checked 2026-11-15); only the strongest is proposed.
export const EXCLUSIVE_LABELS = [
  ['TRANSIENT_POST_MEAL_HYPER', 'PERSISTENT_POST_MEAL_HYPER'],
  ['TRANSIENT_HYPO', 'PROLONGED_HYPO'],
  ['CARBOHYDRATE_UNDERESTIMATION', 'CARBOHYDRATE_OVERESTIMATION'],
];

// Ranked suggestions for approve/reject review. `suggested` means the label passed its
// threshold; other ranked labels are shown as alternatives. Unmodeled labels (score 0) are omitted.
export function rankSuggestions(model, features, { alternatives = 3 } = {}) {
  const probabilities = scoreEpisode(model, features);
  const threshold = label => model.thresholds?.[label] ?? model.threshold ?? 0.5;
  const ranked = model.labels.filter(label => probabilities[label] > 0)
    .map(label => ({ label, probability: probabilities[label], threshold: threshold(label), suggested: probabilities[label] >= threshold(label) }))
    .sort((a, b) => b.probability - a.probability);
  for (const group of EXCLUSIVE_LABELS) {
    // Ranked is sorted, so the first suggested member of a group is the strongest.
    let kept = false;
    for (const row of ranked.filter(r => group.includes(r.label) && r.suggested)) { if (kept) row.suggested = false; kept = true; }
  }
  const suggested = ranked.filter(row => row.suggested);
  return [...suggested, ...ranked.filter(row => !row.suggested).slice(0, alternatives)];
}
