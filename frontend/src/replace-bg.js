// REPLACE-BG HDeviceCGM: relative study days, never calendar dates.
export function replaceBgSchema(header) {
  const names = header.replace(/^\uFEFF/, '').trim().split('|').map(x => x.trim());
  const columns = Object.fromEntries(names.map((name, index) => [name === 'PtId' ? 'PtID' : name, index]));
  const type = names.includes('GlucoseValue') ? 'cgm' : names.includes('BolusType') ? 'bolus' : names.includes('BasalType') ? 'basal' : names.includes('CarbInput') ? 'meal' : null;
  const required = ['PtID', 'DeviceDtTmDaysFromEnroll', 'DeviceTm', ...(type === 'cgm' ? ['RecordType'] : [])];
  if (!type || required.some(name => !(name in columns))) {
    throw new Error('Selectează HDeviceCGM.txt, HDeviceWizard.txt, HDeviceBolus.txt sau HDeviceBasal.txt din Data Tables.');
  }
  return { ...columns, type };
}

export function parseReplaceBgRow(line, schema) {
  const fields = line.trimEnd().split('|');
  const value = name => (fields[schema[name]] ?? '').trim();
  if (schema.type === 'cgm' && value('RecordType') !== 'CGM') return null;
  const participant = value('PtID');
  const rawDay = value('DeviceDtTmDaysFromEnroll');
  const time = value('DeviceTm');
  if (!participant || !/^-?\d+$/.test(rawDay) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) return null;
  const day = Number(rawDay);
  const [h, m, s] = time.split(':').map(Number);
  if (!Number.isSafeInteger(day) || h > 23 || m > 59 || s > 59) return null;
  if (schema.type !== 'cgm') {
    const number = name => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value(name)) && Number.isFinite(Number(value(name))) ? Number(value(name)) : null;
    const raw = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== 'type').map(([key]) => [key, value(key)]));
    const base = { participant, day, time, minute: h * 60 + m + s / 60, recordId: value('RecID'), kind: schema.type, raw };
    if (schema.type === 'meal') {
      const carbs = number('CarbInput');
      return carbs > 0 ? { ...base, carbs, bolusId: value('ParentHDeviceBolusID') } : null;
    }
    if (schema.type === 'bolus') {
      const normal = number('Normal'), extended = number('Extended');
      const type = value('BolusType');
      const units = type.toLowerCase() === 'injected' ? number('InjValue')
        : normal === null && extended === null ? null : (normal ?? 0) + (extended ?? 0);
      return { ...base, type, units, normal, extended };
    }
    return { ...base, type: value('BasalType'), rate: number('Rate'), durationMs: number('Duration') };
  }
  const rawGlucose = value('GlucoseValue');
  const missing = ['', '.', 'NA', 'NaN'].includes(rawGlucose);
  if (!missing && !/^\d+(\.\d+)?$/.test(rawGlucose)) return null;
  const bg = missing ? null : Number(rawGlucose);
  if (bg !== null && (!Number.isFinite(bg) || bg <= 0)) return null;
  return { participant, day, time, minute: h * 60 + m + s / 60, bg, event: bg === null ? 'MISSING' : 'NONE', recordId: value('RecID') };
}

// Blob slices are decoded as single-byte text: this ASCII table's offsets remain byte-exact.
export async function* replaceBgLines(blob, start = 0, end = blob.size) {
  const chunkSize = 1024 * 1024;
  let pending = '', offset = start;
  const decoder = new TextDecoder('windows-1252');
  for (let position = start; position < end; position += chunkSize) {
    pending += decoder.decode(await blob.slice(position, Math.min(end, position + chunkSize)).arrayBuffer());
    let cursor = 0, newline;
    while ((newline = pending.indexOf('\n', cursor)) !== -1) {
      const length = newline + 1 - cursor;
      yield { line: pending.slice(cursor, newline).replace(/\r$/, ''), start: offset, end: offset + length };
      offset += length;
      cursor = newline + 1;
    }
    pending = pending.slice(cursor);
    if (pending.length > chunkSize) throw new Error('Fișier invalid: rând mai mare de 1 MB.');
  }
  if (pending) yield { line: pending.replace(/\r$/, ''), start: offset, end };
}

export function trainingCsv(entries) {
  const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return 'participant_id,study_day,time,glucose_mg_dl,record_id\n' + entries.map(row =>
    [row.participant, row.day, row.time, row.bg, row.recordId].map(quote).join(',')).join('\n');
}

// Treatment fields retain their source units; bolus duration differs by upload provider.
export function treatmentCsv(entries) {
  const columns = ['participant_id', 'study_day', 'time', 'kind', 'record_id', 'carb_input_raw', 'recorded_bolus_units', 'normal_units', 'extended_units', 'basal_rate_u_per_hour', 'basal_duration_ms', 'linked_bolus_id', 'source_fields_json'];
  const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return columns.join(',') + '\n' + entries.map(row => [row.participant, row.day, row.time, row.kind, row.recordId, row.carbs, row.units, row.normal, row.extended, row.rate, row.durationMs, row.bolusId, JSON.stringify(row.raw)].map(quote).join(',')).join('\n');
}

// Prefer a usable glucose series when opening a participant or completing an import.
export function selectGlucoseDay(participants, participant = '', day = '') {
  const current = participants.find(item => item.id === participant)
    || participants.find(item => item.days.some(value => value.glucoseCount > 0))
    || participants[0];
  if (!current) return { participant: '', day: '' };
  const previous = current.days.find(item => String(item.day) === String(day));
  const selected = previous?.glucoseCount > 0 ? previous
    : current.days.find(item => item.glucoseCount > 0) || previous || current.days[0];
  return { participant: current.id, day: String(selected.day) };
}
