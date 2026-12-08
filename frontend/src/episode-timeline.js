// Deterministic minute-by-minute description of an episode window. It is the factual
// input for text generation: the language model narrates these facts, it never derives them.
const minute = at => Date.parse(`${at}Z`) / 60000;
const finite = value => Number.isFinite(value);
const round1 = value => Math.round(value * 10) / 10;

// Same thresholds as the detector (glycemic.js POLICY): hypo < 70, hyper > 180.
export const GLUCOSE_ZONES = Object.freeze([
  { code: 'SEVERE_HYPO', below: 54, ro: 'hipoglicemie severă (<54)' },
  { code: 'HYPO', below: 70, ro: 'hipoglicemie (54–69)' },
  { code: 'IN_RANGE', below: 181, ro: 'zona țintă (70–180)' },
  { code: 'HYPER', below: 251, ro: 'hiperglicemie (181–250)' },
  { code: 'SEVERE_HYPER', below: Infinity, ro: 'hiperglicemie severă (>250)' },
]);
export const glucoseZone = value => GLUCOSE_ZONES.find(zone => value < zone.below);

const BOUNDARIES = [
  { value: 54, up: 'iese din hipoglicemia severă (≥54)', down: 'intră în hipoglicemie severă (<54)' },
  { value: 70, up: 'iese din hipoglicemie (≥70)', down: 'intră în hipoglicemie (<70)' },
  { value: 181, up: 'intră în hiperglicemie (>180)', down: 'revine în țintă (≤180)' },
  { value: 251, up: 'intră în hiperglicemie severă (>250)', down: 'iese din hiperglicemia severă (≤250)' },
];

// Conflicting CGM values at one timestamp are unknown, as in the classifier features.
function cgmPoints(observations, onset) {
  const byTime = new Map();
  for (const o of observations) {
    if (o.kind !== 'cgm') continue;
    const t = minute(o.at);
    if (!finite(t)) continue;
    const value = finite(o.value) ? o.value : null;
    byTime.set(t, byTime.has(t) && byTime.get(t) !== value ? null : value);
  }
  return [...byTime].sort((a, b) => a[0] - b[0]).map(([t, value]) => ({ min: Math.round(t - onset), value }));
}

// Contiguous runs of valid readings; a gap > maxGap minutes or a missing value splits them.
function runs(points, maxGap) {
  const result = [], gaps = [];
  let current = [];
  for (const point of points) {
    const previous = current.at(-1);
    if (point.value === null || (previous && point.min - previous.min > maxGap)) {
      if (previous) gaps.push({ from_min: previous.min, to_min: point.min });
      if (current.length) result.push(current);
      current = point.value === null ? [] : [point];
      continue;
    }
    current.push(point);
  }
  if (current.length) result.push(current);
  return { runs: result, gaps };
}

// Zigzag turning points: an extreme is confirmed once glucose reverses from it by >= reversal.
export function turningPoints(run, reversal = 20) {
  if (run.length < 2) return [...run];
  const pivots = [run[0]];
  let direction = 0, candidate = run[0], high = run[0], low = run[0];
  for (const point of run.slice(1)) {
    if (direction === 0) {
      if (point.value > high.value) high = point;
      if (point.value < low.value) low = point;
      if (point.value - low.value >= reversal) { if (low !== run[0]) pivots.push(low); direction = 1; candidate = point; }
      else if (high.value - point.value >= reversal) { if (high !== run[0]) pivots.push(high); direction = -1; candidate = point; }
    } else if (direction * (point.value - candidate.value) >= 0) candidate = point;
    else if (Math.abs(candidate.value - point.value) >= reversal) { pivots.push(candidate); direction = -direction; candidate = point; }
  }
  const last = run.at(-1);
  if (direction !== 0 && candidate !== last && candidate !== pivots.at(-1)) pivots.push(candidate);
  if (last !== pivots.at(-1)) pivots.push(last);
  return pivots;
}

function phase(run, a, b, reversal) {
  const inside = run.filter(p => p.min >= a.min && p.min <= b.min);
  const values = inside.map(p => p.value), change = b.value - a.value;
  return {
    from_min: a.min, to_min: b.min,
    trend: Math.abs(change) < reversal ? 'STABLE' : change > 0 ? 'RISE' : 'FALL',
    start_glucose: a.value, end_glucose: b.value, min_glucose: Math.min(...values), max_glucose: Math.max(...values),
    rate_mg_dl_per_min: b.min > a.min ? round1(change / (b.min - a.min)) : 0,
    start_zone: glucoseZone(a.value).code, end_zone: glucoseZone(b.value).code,
  };
}

// A zigzag leg can begin or end on a plateau (flat before a meal, hyper plateau before a fall).
// Split off a leading/trailing stretch of >= minPlateau minutes that stays within reversal/2.
function splitPlateaus(run, a, b, reversal, minPlateau) {
  const inside = run.filter(p => p.min >= a.min && p.min <= b.min), band = reversal / 2;
  let start = 0, end = inside.length - 1;
  while (start + 1 < inside.length && Math.abs(inside[start + 1].value - a.value) <= band) start++;
  while (end - 1 > start && Math.abs(inside[end - 1].value - b.value) <= band) end--;
  const cuts = [a];
  if (start > 0 && inside[start].min - a.min >= minPlateau) cuts.push(inside[start]);
  if (end < inside.length - 1 && b.min - inside[end].min >= minPlateau && inside[end] !== cuts.at(-1)) cuts.push(inside[end]);
  cuts.push(b);
  return cuts;
}

function nearestGlucose(points, at, tolerance = 10) {
  const best = points.filter(p => p.value !== null && Math.abs(p.min - at) <= tolerance)
    .sort((x, y) => Math.abs(x.min - at) - Math.abs(y.min - at) || x.min - y.min)[0];
  return best ? best.value : null;
}

// Treatments as recorded; absence of a record is not evidence of absence of treatment.
function treatments(observations, onset, points) {
  const rows = [];
  for (const o of observations) {
    const kind = o.kind === 'delivered_bolus' ? 'BOLUS' : ['recorded_carbs', 'recorded_carbs_raw'].includes(o.kind) ? 'CARBS' : null;
    if (!kind || !finite(o.value) || o.value <= 0) continue;
    const at = Math.round(minute(o.at) - onset);
    const before = nearestGlucose(points, at - 30), now = nearestGlucose(points, at);
    rows.push({ id: o.id, min: at, kind, value: o.value, unit: kind === 'BOLUS' ? 'U' : 'g',
      unit_verified: o.kind !== 'recorded_carbs_raw', glucose_at: now,
      delta_previous_30m: before !== null && now !== null ? now - before : null });
  }
  return rows.sort((a, b) => a.min - b.min || a.kind.localeCompare(b.kind));
}

export function episodeTimeline(context, { reversal = 20, maxGap = 10, minPlateau = 30, debounce = 15 } = {}) {
  const { event, observations } = context;
  const onset = minute(event.start_at);
  const points = cgmPoints(observations, onset);
  const { runs: segments, gaps } = runs(points, maxGap);
  const phases = [], crossings = [];
  for (const run of segments) {
    const zigzag = turningPoints(run, reversal);
    const pivots = zigzag.flatMap((p, i) => i === 0 ? [p] : splitPlateaus(run, zigzag[i - 1], p, reversal, minPlateau).slice(1));
    for (let i = 1; i < pivots.length; i++) {
      const next = phase(run, pivots[i - 1], pivots[i], reversal), last = phases.at(-1);
      // Adjacent stable stretches in the same run are one plateau.
      if (last && last.trend === 'STABLE' && next.trend === 'STABLE' && last.to_min === next.from_min) Object.assign(last, phase(run, { min: last.from_min, value: last.start_glucose }, pivots[i], reversal));
      else phases.push(next);
    }
    for (const boundary of BOUNDARIES) {
      const found = [];
      for (let i = 1; i < run.length; i++) {
        const a = run[i - 1], b = run[i];
        if (a.value < boundary.value && b.value >= boundary.value) found.push({ min: b.min, glucose: b.value, direction: 'UP', text: boundary.up });
        if (a.value >= boundary.value && b.value < boundary.value) found.push({ min: b.min, glucose: b.value, direction: 'DOWN', text: boundary.down });
      }
      // Hysteresis: a crossing undone within debounce minutes is sensor noise; drop both.
      for (let i = 0; i < found.length; i++) {
        if (found[i + 1] && found[i + 1].min - found[i].min < debounce) { i++; continue; }
        crossings.push(found[i]);
      }
    }
  }
  const valid = points.filter(p => p.value !== null);
  const pick = better => valid.length ? valid.reduce((best, p) => better(p.value, best.value) ? p : best) : null;
  const minutesInZone = Object.fromEntries(GLUCOSE_ZONES.map(zone => [zone.code, 0]));
  for (const run of segments) for (let i = 1; i < run.length; i++) minutesInZone[glucoseZone(run[i - 1].value).code] += run[i].min - run[i - 1].min;
  return {
    onset_at: event.start_at,
    episode: { type: event.type, duration_minutes: Math.round(event.duration_minutes),
      extreme_glucose: event.type === 'HYPO' ? event.min_glucose : event.max_glucose,
      end_min: Math.round(minute(event.end_at) - onset) },
    window: { from_min: points[0]?.min ?? null, to_min: points.at(-1)?.min ?? null },
    points, phases, crossings, gaps, treatments: treatments(observations, onset, points),
    peak: pick((a, b) => a > b), nadir: pick((a, b) => a < b), minutes_in_zone: minutesInZone,
  };
}

const signed = value => `${value > 0 ? '+' : ''}${value}`;
// Device clock time (HH:MM) of a minute relative to onset; other days are marked explicitly.
export function clockAt(timeline, offset) {
  const onset = Date.parse(`${timeline.onset_at}Z`), value = new Date(onset + offset * 60000).toISOString();
  const days = Math.round((Date.parse(`${value.slice(0, 10)}T00:00:00Z`) - Date.parse(`${timeline.onset_at.slice(0, 10)}T00:00:00Z`)) / 86400000);
  return `${value.slice(11, 16)}${days === 0 ? '' : days === 1 ? ' (ziua următoare)' : days === -1 ? ' (ziua anterioară)' : ` (${signed(days)} zile)`}`;
}
const zoneName = code => GLUCOSE_ZONES.find(zone => zone.code === code).ro;
const TREND = { RISE: 'creștere', FALL: 'scădere', STABLE: 'stabil' };

// Romanian fact list with stable IDs ([F1], [F2], ...) for citations; times are clock times.
export function timelineFacts(timeline) {
  const at = offset => clockAt(timeline, offset);
  const rows = [];
  for (const p of timeline.phases) {
    const zones = p.start_zone === p.end_zone ? zoneName(p.start_zone) : `din ${zoneName(p.start_zone)} în ${zoneName(p.end_zone)}`;
    const text = p.trend === 'STABLE'
      ? `${at(p.from_min)} → ${at(p.to_min)}: stabil, între ${p.min_glucose} și ${p.max_glucose} mg/dL, ${zones}`
      : `${at(p.from_min)} → ${at(p.to_min)}: ${TREND[p.trend]} de la ${p.start_glucose} la ${p.end_glucose} mg/dL (${signed(p.rate_mg_dl_per_min)} mg/dL/min), ${zones}`;
    rows.push({ min: p.from_min, order: 1, kind: 'PHASE', text });
  }
  for (const c of timeline.crossings) rows.push({ min: c.min, order: 2, kind: 'CROSSING', text: `${at(c.min)}: ${c.text}, glicemia ${c.glucose} mg/dL` });
  for (const t of timeline.treatments) {
    const context = t.glucose_at === null ? 'glicemia necunoscută'
      : `glicemia ${t.glucose_at} mg/dL${t.delta_previous_30m === null ? '' : `, ${signed(t.delta_previous_30m)} mg/dL în ultimele 30 min`}`;
    const what = t.kind === 'BOLUS' ? `bolus ${t.value} U` : `carbohidrați înregistrați ${t.value} g${t.unit_verified ? '' : ' (unitatea din sursă nu e confirmată)'}`;
    rows.push({ min: t.min, order: 0, kind: t.kind, source_id: t.id, text: `${at(t.min)}: ${what}; ${context}` });
  }
  for (const g of timeline.gaps) rows.push({ min: g.from_min, order: 3, kind: 'GAP', text: `${at(g.from_min)} → ${at(g.to_min)}: lipsesc date CGM` });
  for (const [kind, point, label] of [['PEAK', timeline.peak, 'maximul ferestrei'], ['NADIR', timeline.nadir, 'minimul ferestrei']]) {
    if (point) rows.push({ min: point.min, order: 4, kind, text: `${at(point.min)}: ${label}, ${point.value} mg/dL` });
  }
  return rows.sort((a, b) => a.min - b.min || a.order - b.order).map((row, i) => ({ id: `F${i + 1}`, ...row }));
}

export function timelineText(timeline) {
  const e = timeline.episode;
  const head = `Episod ${e.type}: debut la ${clockAt(timeline, 0)}, sfârșit la ${clockAt(timeline, e.end_min)} (${e.duration_minutes} min), `
    + `${e.type === 'HYPO' ? 'minim' : 'maxim'} ${e.extreme_glucose} mg/dL. Orele sunt ale dispozitivului.`;
  const zones = Object.entries(timeline.minutes_in_zone).filter(([, m]) => m > 0).map(([code, m]) => `${zoneName(code)}: ${m} min`).join('; ');
  return [head, `Timp pe zone în fereastră: ${zones}.`, ...timelineFacts(timeline).map(f => `[${f.id}] ${f.text}`)].join('\n');
}

// --- Readable story and per-meal analysis (deterministic, shown to the user as is) ---
const VERB = { RISE: 'crește', FALL: 'scade', STABLE: 'stabilă' };
const trendWord = delta => delta === null ? '' : delta >= 20 ? `în creștere (+${delta} în 30 min)` : delta <= -20 ? `în scădere (${delta} în 30 min)` : 'stabilă';

// Meals: recorded carbs with the bolus recorded within 15 min; boluses alone are corrections.
export function mealAnalysis(timeline) {
  const points = timeline.points.filter(p => p.value !== null);
  // REPLACE-BG sometimes repeats the same carbohydrate record; keep one per time and value.
  const carbs = timeline.treatments.filter((t, i, all) => t.kind === 'CARBS' && all.findIndex(o => o.kind === 'CARBS' && o.min === t.min && o.value === t.value) === i);
  const boluses = timeline.treatments.filter(t => t.kind === 'BOLUS');
  const used = new Set();
  const rows = [];
  for (const meal of carbs) {
    const bolus = boluses.filter(b => !used.has(b) && Math.abs(b.min - meal.min) <= 15).sort((a, b) => Math.abs(a.min - meal.min) - Math.abs(b.min - meal.min))[0];
    if (bolus) used.add(bolus);
    rows.push({ kind: 'MEAL', min: bolus ? Math.min(meal.min, bolus.min) : meal.min, carbs_g: meal.value, carbs_unit_verified: meal.unit_verified, bolus_u: bolus?.value ?? null });
  }
  for (const bolus of boluses.filter(b => !used.has(b))) rows.push({ kind: 'CORRECTION', min: bolus.min, carbs_g: null, bolus_u: bolus.value });
  rows.sort((a, b) => a.min - b.min);
  return rows.map((row, i) => {
    const next = rows[i + 1]?.min ?? Infinity;
    const near = (t, tol = 10) => points.filter(p => Math.abs(p.min - t) <= tol).sort((a, b) => Math.abs(a.min - t) - Math.abs(b.min - t))[0]?.value ?? null;
    const start = near(row.min), before = near(row.min - 30);
    // Look up to 5 h ahead (rapid insulin action), but stop at the next meal/bolus so effects are not mixed.
    const horizon = Math.min(row.min + 300, next);
    const after = points.filter(p => p.min > row.min && p.min <= horizon);
    const peak = after.length ? after.reduce((a, b) => b.value > a.value ? b : a) : null;
    const low = after.length ? after.reduce((a, b) => b.value < a.value ? b : a) : null;
    const hypo = after.find(p => p.value < 70) ?? null;
    const at3h = row.min + 180 <= horizon ? near(row.min + 180, 15) : null;
    return { ...row, at: clockAt(timeline, row.min), ratio_g_per_u: row.carbs_g && row.bolus_u ? Math.round(row.carbs_g / row.bolus_u * 10) / 10 : null,
      glucose_at: start, delta_previous_30m: start !== null && before !== null ? start - before : null,
      observed_until: horizon === Infinity ? null : clockAt(timeline, horizon), next_treatment_within_4h: next < row.min + 300,
      peak: peak && start !== null && peak.value - start >= 15 ? { value: peak.value, at: clockAt(timeline, peak.min), after_min: peak.min - row.min } : null,
      low: low && start !== null && start - low.value >= 15 ? { value: low.value, at: clockAt(timeline, low.min), after_min: low.min - row.min } : null,
      hypo_at: hypo ? clockAt(timeline, hypo.min) : null, glucose_3h: at3h };
  });
}

export function mealText(meal) {
  const head = meal.kind === 'MEAL'
    ? `${meal.at} masă ${meal.carbs_g} g${meal.bolus_u ? ` + bolus ${meal.bolus_u} U (1 U la ${meal.ratio_g_per_u} g)` : ', fără bolus înregistrat'}`
    : `${meal.at} bolus ${meal.bolus_u} U fără carbohidrați (corecție)`;
  const parts = [meal.glucose_at === null ? 'glicemia necunoscută' : `glicemia ${meal.glucose_at}${meal.delta_previous_30m === null ? '' : `, ${trendWord(meal.delta_previous_30m)}`}`];
  if (meal.peak) parts.push(`urcă până la ${meal.peak.value} la ${meal.peak.at} (după ${meal.peak.after_min} min)`);
  if (meal.low) parts.push(`coboară până la ${meal.low.value} la ${meal.low.at} (după ${meal.low.after_min} min)`);
  if (meal.hypo_at) parts.push(`hipoglicemie de la ${meal.hypo_at}`);
  if (meal.glucose_3h !== null) parts.push(`după 3 h: ${meal.glucose_3h} (${signed(meal.glucose_3h - meal.glucose_at)} față de bolus)`);
  if (meal.next_treatment_within_4h) parts.push(`urmărit doar până la ${meal.observed_until}, când urmează altă masă sau alt bolus`);
  return `${head}: ${parts.join('; ')}.`;
}

// Short chronological lines for people: phases plus treatments, without minor threshold flicker.
export function episodeStory(timeline) {
  const lines = [];
  for (const p of timeline.phases) {
    if (p.to_min - p.from_min < 15 && Math.abs(p.end_glucose - p.start_glucose) < 30) continue;
    const span = `${clockAt(timeline, p.from_min)}–${clockAt(timeline, p.to_min)}`;
    const inside = timeline.crossings.filter(c => c.min > p.from_min && c.min <= p.to_min && /intră|revine/.test(c.text)).sort((a, b) => a.min - b.min);
    const marks = inside.map(c => `${c.text.replace(/ \(.*\)$/, '').replace('intră în ', '').replace('revine în țintă', 'în țintă')} de la ${clockAt(timeline, c.min)}`);
    const text = p.trend === 'STABLE' ? `stabilă, ${p.min_glucose}–${p.max_glucose} mg/dL` : `${VERB[p.trend]} de la ${p.start_glucose} la ${p.end_glucose} mg/dL`;
    lines.push({ min: p.from_min, at: span, text: marks.length ? `${text} (${marks.join(', ')})` : text });
  }
  for (const meal of mealAnalysis(timeline)) {
    const what = meal.kind === 'MEAL' ? `masă ${meal.carbs_g} g${meal.bolus_u ? ` + bolus ${meal.bolus_u} U` : ', fără bolus'}` : `bolus de corecție ${meal.bolus_u} U`;
    lines.push({ min: meal.min, at: meal.at, text: `${what}${meal.glucose_at === null ? '' : `, glicemia ${meal.glucose_at} ${trendWord(meal.delta_previous_30m)}`.trimEnd()}`, treatment: true });
  }
  for (const g of timeline.gaps) if (g.to_min - g.from_min >= 20) lines.push({ min: g.from_min, at: `${clockAt(timeline, g.from_min)}–${clockAt(timeline, g.to_min)}`, text: 'lipsesc date CGM' });
  return lines.sort((a, b) => a.min - b.min || (b.treatment ? 1 : 0) - (a.treatment ? 1 : 0)).map(({ at, text, treatment }) => ({ at, text, treatment: Boolean(treatment) }));
}

// Rule-based interpretations (the labeling rubric applied by code). The language model explains
// these; it is not asked to discover them, which a small model does unreliably.
export const SIGNAL_CODES = ['NO_BOLUS', 'LATE_BOLUS', 'BOLUS_AT_LOW', 'TOO_MUCH_INSULIN', 'SPIKE_THEN_LOW', 'EARLY_BOLUS', 'TOO_LITTLE_INSULIN',
  'GOOD_DOSE_SPIKE', 'HYPO_MEAL_LATE_BOLUS', 'HYPO_TREATMENT_RISE', 'UNRECORDED_RISE', 'STACKED_INSULIN'];
// Signals that can bear on the episode itself: from 4 h before onset to 1 h after it ends.
export function relevantSignals(timeline) {
  return episodeSignals(timeline).filter(row => row.min >= -240 && row.min <= timeline.episode.end_min + 60);
}
export function episodeSignals(timeline) {
  const meals = mealAnalysis(timeline), at = m => clockAt(timeline, m), signals = [];
  for (const m of meals.filter(row => row.kind === 'MEAL' && row.glucose_at !== null)) {
    const what = `masa de la ${m.at} (${m.carbs_g} g${m.bolus_u ? `, ${m.bolus_u} U` : ''})`;
    const bigRise = Boolean(m.peak && m.peak.value - m.glucose_at >= 40);
    // A fall from a high start is expected (the bolus includes a correction); only a fall to < 100 counts.
    const fellBelow = Boolean(m.hypo_at || (m.low && m.low.value < 100 && m.glucose_at - m.low.value >= 30));
    if (!m.bolus_u) signals.push({ code: 'NO_BOLUS', min: m.min, text: `Pentru ${what} nu e înregistrat niciun bolus.` });
    if (m.delta_previous_30m !== null && m.delta_previous_30m >= 20) signals.push({ code: 'LATE_BOLUS', min: m.min, label: 'BOLUS_AFTER_MEAL',
      text: `La ${m.at} glicemia urca deja când s-a dat bolusul (+${m.delta_previous_30m} mg/dL în 30 min): bolusul a fost dat după începutul mesei.` });
    if (m.bolus_u && m.glucose_at < 90) signals.push({ code: 'BOLUS_AT_LOW', min: m.min, text: `Bolusul de la ${m.at} a fost dat cu glicemia la ${m.glucose_at} mg/dL, aproape de hipoglicemie.` });
    if (m.bolus_u && fellBelow && !bigRise) signals.push({ code: 'TOO_MUCH_INSULIN', min: m.min, label: 'CARBOHYDRATE_OVERESTIMATION',
      text: `După ${what} glicemia a coborât de la ${m.glucose_at} la ${m.low.value} mg/dL (${m.low.at})${m.hypo_at ? `, cu hipoglicemie de la ${m.hypo_at}` : ''}, fără să urce: insulina a fost prea multă pentru masă (carbohidrați supraestimați sau raport prea mare).` });
    const spikeThenLow = Boolean(m.bolus_u && bigRise && m.low && m.low.after_min > m.peak.after_min && (m.hypo_at || m.low.value < 80));
    if (spikeThenLow) signals.push({ code: 'SPIKE_THEN_LOW', min: m.min, label: 'CARBOHYDRATE_OVERESTIMATION',
      text: `După ${what} glicemia a urcat la ${m.peak.value} (${m.peak.at}), apoi a coborât sub nivelul de la bolus, la ${m.low.value} (${m.low.at})${m.hypo_at ? `, cu hipoglicemie de la ${m.hypo_at}` : ''}: insulina totală a fost prea multă; vârful arată că insulina a acționat după carbohidrați (bolus prea târziu sau masă rapidă).` });
    if (m.bolus_u && m.peak && m.peak.value - m.glucose_at >= 20 && m.low && m.low.after_min <= 60 && m.low.after_min < m.peak.after_min && m.glucose_at - m.low.value >= 20) signals.push({ code: 'EARLY_BOLUS', min: m.min, label: 'BOLUS_BEFORE_MEAL',
      text: `După bolusul de la ${m.at} glicemia a scăzut întâi (${m.low.value} la ${m.low.at}) și abia apoi a urcat: bolus dat prea devreme sau masă întârziată.` });
    if (m.glucose_3h !== null && !m.hypo_at && (m.glucose_3h > 180 || m.glucose_3h - m.glucose_at >= 50)) signals.push({ code: 'TOO_LITTLE_INSULIN', min: m.min, label: 'CARBOHYDRATE_UNDERESTIMATION',
      text: `La 3 ore după ${what} glicemia era încă ${m.glucose_3h} mg/dL (${signed(m.glucose_3h - m.glucose_at)} față de bolus): insulina a fost prea puțină pentru masă (carbohidrați subestimați).` });
    if (bigRise && !spikeThenLow && m.glucose_3h !== null && !m.hypo_at && Math.abs(m.glucose_3h - m.glucose_at) <= 30) signals.push({ code: 'GOOD_DOSE_SPIKE', min: m.min, label: 'TRANSIENT_POST_MEAL_HYPER',
      text: `După ${what} glicemia a urcat la ${m.peak.value} (${m.peak.at}) și în 3 ore a revenit aproape de nivelul de la bolus (${m.glucose_3h}): doza a fost potrivită; vârful ține de momentul bolusului.` });
  }
  // Rises of >= 50 mg/dL without a meal recorded around their start.
  for (const p of timeline.phases.filter(row => row.trend === 'RISE' && row.end_glucose - row.start_glucose >= 50 && row.start_glucose < 180)) {
    if (meals.some(m => m.kind === 'MEAL' && m.min >= p.from_min - 45 && m.min <= p.from_min + 20)) continue;
    // A meal recorded 20-75 min after the rise began: eaten first, bolus later (not an unrecorded meal).
    // From a hypo the window is shorter: beyond 45 min a separate hypo treatment is more likely.
    const fromHypo = p.start_glucose < 70;
    const lateRecord = meals.find(m => m.kind === 'MEAL' && m.min > p.from_min + 20 && m.min <= p.from_min + (fromHypo ? 45 : 75));
    if (lateRecord && fromHypo) {
      signals.push({ code: 'HYPO_MEAL_LATE_BOLUS', label: 'BOLUS_AFTER_MEAL', min: p.from_min,
        text: `Creșterea de la ${at(p.from_min)} pornește din hipoglicemie (${p.start_glucose} mg/dL), iar masa de la ${lateRecord.at} (${lateRecord.carbs_g} g${lateRecord.bolus_u ? `, ${lateRecord.bolus_u} U` : ''}) e înregistrată după ${lateRecord.min - p.from_min} min: probabil masa a corectat și hipoglicemia, cu bolusul dat după ce glicemia urca deja. Datele nu arată dacă s-au luat și carbohidrați separat pentru hipoglicemie.` });
      continue;
    }
    if (lateRecord) {
      if (!signals.some(row => row.code === 'LATE_BOLUS' && row.min === lateRecord.min)) signals.push({ code: 'LATE_BOLUS', label: 'BOLUS_AFTER_MEAL', min: lateRecord.min,
        text: `Glicemia a început să urce la ${at(p.from_min)}, iar masa și bolusul au fost înregistrate abia la ${lateRecord.at} (după ${lateRecord.min - p.from_min} min): bolusul a fost dat după începutul mesei.` });
      continue;
    }
    const later = meals.filter(m => m.kind === 'MEAL' && m.min > p.from_min + 20 && m.min < p.to_min);
    const added = later.length ? `; pe parcurs s-a adăugat ${later.map(m => `masa de la ${m.at} (${m.carbs_g} g${m.bolus_u ? `, ${m.bolus_u} U` : ''})`).join(' și ')}` : '';
    if (p.start_glucose < 70) signals.push({ code: 'HYPO_TREATMENT_RISE', min: p.from_min, label: p.end_glucose > 180 ? 'SUSPECTED_HYPO_OVERCORRECTION_HYPER' : undefined,
      text: `Creșterea de la ${at(p.from_min)} pornește din hipoglicemie (${p.start_glucose} mg/dL) înainte de vreo masă înregistrată: carbohidrați luați pentru hipoglicemie, neînregistrați${p.end_glucose > 180 ? `, probabil prea mulți (ajunge la ${p.end_glucose} la ${at(p.to_min)})` : ''}${added}.` });
    else signals.push({ code: 'UNRECORDED_RISE', min: p.from_min, label: 'UNRECORDED_MEAL',
      text: `Creșterea de la ${at(p.from_min)} (${p.start_glucose} → ${p.end_glucose} mg/dL) nu are o masă înregistrată la început: masă sau gustare nedeclarată${added}.` });
  }
  // Several boluses in the 4 h before a hypoglycemia: insulin on board adds up.
  for (const c of timeline.crossings.filter(row => row.direction === 'DOWN' && row.text.startsWith('intră în hipoglicemie ('))) {
    const recent = timeline.treatments.filter(t => t.kind === 'BOLUS' && t.min < c.min && t.min >= c.min - 240);
    if (recent.length >= 2) signals.push({ code: 'STACKED_INSULIN', min: c.min, label: 'SUSPECTED_RESIDUAL_INSULIN_HYPO',
      text: `Înaintea hipoglicemiei de la ${at(c.min)} s-au dat ${recent.length} bolusuri în 4 ore (${recent.map(t => `${t.value} U la ${at(t.min)}`).join(', ')}): insulina activă s-a cumulat.` });
  }
  return signals.sort((a, b) => a.min - b.min);
}
