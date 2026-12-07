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
    episode: { type: event.type, duration_minutes: Math.round(event.duration_minutes),
      extreme_glucose: event.type === 'HYPO' ? event.min_glucose : event.max_glucose,
      end_min: Math.round(minute(event.end_at) - onset) },
    window: { from_min: points[0]?.min ?? null, to_min: points.at(-1)?.min ?? null },
    phases, crossings, gaps, treatments: treatments(observations, onset, points),
    peak: pick((a, b) => a > b), nadir: pick((a, b) => a < b), minutes_in_zone: minutesInZone,
  };
}

const signed = value => `${value > 0 ? '+' : ''}${value}`;
const at = value => `min ${signed(value)}`;
const zoneName = code => GLUCOSE_ZONES.find(zone => zone.code === code).ro;
const TREND = { RISE: 'creștere', FALL: 'scădere', STABLE: 'stabil' };

// Romanian fact list with stable IDs ([F1], [F2], ...) that generated text must cite.
export function timelineFacts(timeline) {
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
  const head = `Episod ${e.type}, minutul 0 = debutul episodului, durata ${e.duration_minutes} min (se termină la ${at(e.end_min)}), `
    + `${e.type === 'HYPO' ? 'minim' : 'maxim'} ${e.extreme_glucose} mg/dL.`;
  const zones = Object.entries(timeline.minutes_in_zone).filter(([, m]) => m > 0).map(([code, m]) => `${zoneName(code)}: ${m} min`).join('; ');
  return [head, `Timp pe zone în fereastră: ${zones}.`, ...timelineFacts(timeline).map(f => `[${f.id}] ${f.text}`)].join('\n');
}
