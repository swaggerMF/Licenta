// CSV timestamps are device-local wall times, represented on a UTC axis without conversion.
export const stamp = entry => Date.parse(`${entry.date}T${entry.time}Z`);
export const dayAt = time => new Date(time).toISOString().slice(0, 10);
export const timeAt = time => new Date(time).toISOString().slice(11, 16);
export const validGlucose = entry => !entry.kind && Number.isFinite(entry.bg) && entry.bg > 0;
export function glucoseReadings(entries) {
  const unique = new Map();
  for (const entry of entries.filter(e => !e.kind)) {
    const key = stamp(entry);
    if (!unique.has(key) || validGlucose(entry)) unique.set(key, entry);
  }
  return [...unique.values()].sort((a, b) => stamp(a) - stamp(b));
}
export function summary(entries) {
  const values = glucoseReadings(entries).filter(validGlucose).map(e => e.bg);
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((sum, bg) => sum + (bg - mean) ** 2, 0) / values.length);
  const share = test => values.filter(test).length / values.length * 100;
  return { count: values.length, mean, tir: share(bg => bg >= 70 && bg <= 180), low: share(bg => bg < 70), high: share(bg => bg > 180), cv: sd / mean * 100 };
}
export function episodes(entries) {
  const result = [];
  let current;
  for (const entry of glucoseReadings(entries)) {
    const type = validGlucose(entry) ? entry.bg < 70 ? 'low' : entry.bg > 180 ? 'high' : null : null;
    const at = stamp(entry);
    if (!type) { current = null; continue; }
    if (!current || current.type !== type || at - current.end > 15 * 60000) {
      current = { id: `${at}-${type}`, type, start: at, end: at, min: entry.bg, max: entry.bg, count: 0 };
      result.push(current);
    }
    current.end = at;
    current.count++;
    current.min = Math.min(current.min, entry.bg);
    current.max = Math.max(current.max, entry.bg);
  }
  return result;
}
// CareLink automatic-insulin daily totals are not timestamped boluses.
export const isAutomaticInsulinTotal = entry => entry.description === 'CLOSED_LOOP_AUTO_INSULIN';
export function activeInsulin(events, at, hours) {
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) return null;
  return events.filter(e => e.kind === 'insulin' && !isAutomaticInsulinTotal(e)).reduce((sum, e) => {
    const age = (at - stamp(e)) / 3600000;
    return sum + (age >= 0 && age < hours ? e.units * (1 - age / hours) : 0);
  }, 0);
}
export function parseTreatments(text) {
  let pump = false, headers = [];
  const result = [];
  const number = value => /^\d+(?:[.,]\d+)?$/.test(value || '') ? Number(value.replace(',', '.')) : null;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const fields = line.split(';');
    if (line.includes(';Pump;')) { pump = true; headers = []; continue; }
    if (line.includes(';Sensor;')) { pump = false; continue; }
    if (!pump) continue;
    if (fields[0] === 'Index') { headers = fields; continue; }
    const get = name => fields[headers.indexOf(name)];
    const date = get('Date')?.replaceAll('/', '-'), time = get('Time');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time || '')) continue;
    const at = stamp({ date, time });
    if (!Number.isFinite(at) || dayAt(at) !== date) continue;
    const carbs = number(get('BWZ Carb Input (grams)'));
    const units = number(get('Bolus Volume Delivered (U)'));
    if (carbs > 0) result.push({ date, time, bg: null, event: 'MEAL', kind: 'meal', carbs });
    if (units > 0 && get('Bolus Source') !== 'CLOSED_LOOP_AUTO_INSULIN') result.push({ date, time, bg: null, event: 'BOLUS', kind: 'insulin', units, description: get('Bolus Source') || get('Bolus Type') || 'Bolus' });
  }
  return result;
}

// Visual pairing only; original timestamps/minutes remain available for details and IOB.
export function alignTreatmentMarkers(events, maxDelayMinutes = 15) {
  const sorted = [...events].sort((a, b) => a.minute - b.minute || (a.kind === 'meal' ? -1 : 1));
  const availableMeals = [];
  return sorted.map(event => {
    if (event.kind === 'meal') availableMeals.push(event);
    if (event.kind !== 'insulin') return event;
    const index = availableMeals.findLastIndex(meal => event.minute >= meal.minute && event.minute - meal.minute <= maxDelayMinutes);
    if (index < 0) return event;
    const [meal] = availableMeals.splice(index, 1);
    return { ...event, markerMinute: meal.minute };
  });
}
