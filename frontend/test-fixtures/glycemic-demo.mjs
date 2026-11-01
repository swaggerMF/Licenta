// Entirely synthetic; includes recorded entries, not inferred meals/delivery.
export function syntheticEntries() {
  const entries = [];
  const start = Date.parse('2026-07-24T08:00:00Z');
  for (let minute = 0; minute <= 600; minute += 5) {
    const at = new Date(start + minute * 60000).toISOString();
    entries.push({ date: at.slice(0, 10), time: at.slice(11, 19), bg: minute >= 240 && minute <= 300 ? (minute === 270 ? 265 : 200) : 110, event: 'NONE' });
  }
  entries.push({ date: '2026-07-24', time: '11:30:00', bg: null, kind: 'meal', carbs: 60 });
  entries.push({ date: '2026-07-24', time: '11:25:00', bg: null, kind: 'insulin', units: 6 });
  return entries;
}
