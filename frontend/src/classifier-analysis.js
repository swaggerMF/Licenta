export const analysisReasons = {
  unreviewed: 'De analizat', annotation: 'Adnotare de verificat', missing_context: 'Informație lipsă',
  few_examples: 'Exemple insuficiente', unclear: 'Cauză neclară', checked: 'Verificat',
};

export function labelComparison(prediction, labels) {
  return labels.map(label => {
    const actual = prediction.actual.includes(label), score = prediction.probabilities[label];
    // Per-type runs store tuned per-label thresholds; older runs used 0.5.
    const threshold = prediction.thresholds?.[label] ?? 0.5;
    const predicted = score >= threshold;
    return { label, actual, score, threshold, predicted,
      outcome: actual ? (predicted ? 'correct' : 'missed') : (predicted ? 'extra' : 'absent') };
  });
}

export function episodeComparison(prediction, labels) {
  const rows = labelComparison(prediction, labels);
  return { ...prediction, rows, missed: rows.filter(r => r.outcome === 'missed'),
    extra: rows.filter(r => r.outcome === 'extra'), correct: rows.filter(r => r.outcome === 'correct') };
}

export function contextTreatments(context) {
  const start = Date.parse(`${context.window.start_at}Z`), end = Date.parse(`${context.window.end_at}Z`);
  const observations = context.observations;
  // Replace-BG stores both the original bolus and its normalized immediate component.
  const originalBolusTimes = new Set(observations.filter(o => o.kind === 'recorded_bolus_components').map(o => o.at));
  const number = value => Number.isFinite(value) ? Number(value.toFixed(4)).toLocaleString('ro-RO', { maximumFractionDigits: 4 }) : null;
  return observations.flatMap(o => {
    const at = Date.parse(`${o.at}Z`);
    if (!Number.isFinite(at) || at < start || at > end) return [];
    const base = { id: o.id, minute: (at - start) / 60000, time: o.at.slice(11, 19) };
    const value = number(o.value);
    if (o.kind === 'recorded_carbs_raw' || o.kind === 'recorded_carbs') {
      const raw = o.kind === 'recorded_carbs_raw';
      return [{ ...base, kind: 'meal', carbs: o.value, markerLabel: 'Glucide înregistrate',
        tooltipValue: value === null ? 'Cantitate necunoscută' : raw ? `${value} (CarbInput brut)` : `${value} g glucide`,
        tooltipDescription: raw ? 'Glucide declarate · unitate sursă neconfirmată' : 'Glucide înregistrate' }];
    }
    if (o.kind === 'recorded_bolus_components' || o.kind === 'delivered_bolus') {
      if (o.kind === 'delivered_bolus' && originalBolusTimes.has(o.at)) return [];
      const raw = o.kind === 'recorded_bolus_components';
      return [{ ...base, kind: 'insulin', units: o.value, markerLabel: 'Bolus înregistrat',
        tooltipValue: value === null ? 'Cantitate necunoscută' : `${value} U insulină`,
        tooltipDescription: raw ? `Componente înregistrate · ${o.source_record?.type || 'bolus'} · nu indică livrarea instantanee` : 'Componentă imediată înregistrată' }];
    }
    if (o.kind === 'basal_rate') return [{ ...base, kind: 'basal', markerLabel: 'Insulină bazală',
      tooltipValue: value === null ? 'Rată necunoscută' : `${value} U/oră`, tooltipDescription: 'Începutul înregistrării bazale · rată, nu doză de bolus' }];
    return [];
  });
}
