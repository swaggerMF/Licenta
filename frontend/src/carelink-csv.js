// JavaScript port of the C++ Sensor-section parser in /main.cpp, used where g++
// cannot run (the Android app). It must produce exactly the same entries as
// `parser in.csv --json`; carelink-csv.test.js checks this against the C++ binary.
import { parseTreatments } from './analytics.js';

// Mirrors `stream >> int >> char >> unsigned ...`: leading whitespace and an optional
// sign are accepted, trailing characters after the last number are ignored.
function readNumbers(text, separator) {
  const match = new RegExp(`^\\s*([+-]?\\d+)\\s*${separator}\\s*([+-]?\\d+)\\s*${separator}\\s*([+-]?\\d+)`).exec(text);
  return match ? match.slice(1).map(Number) : null;
}

// std::chrono::year_month_day::ok(): year in [-32767, 32767], real month and day.
function isValidDate(year, month, day) {
  if (year < -32767 || year > 32767 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

// Returns the normalised "YYYY-MM-DD" / "HH:MM:SS" pair, or null when malformed (toTimestamp in C++).
function timestamp(dateText, timeText) {
  const date = readNumbers(dateText, '/');
  if (!date) return null;
  const [year, month, day] = date;
  // Unsigned extraction of a negative month/day fails in the C++ stream as well.
  if (month < 0 || day < 0 || !isValidDate(year, month, day)) return null;
  const time = readNumbers(timeText, ':');
  if (!time) return null;
  const [hour, minute, second] = time;
  if (hour < 0 || minute < 0 || second < 0 || hour > 23 || minute > 59 || second > 59) return null;
  const pad = value => String(value).padStart(2, '0');
  return { date: `${year}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}:${pad(second)}` };
}

function parseEntry(line) {
  const fields = line.split(';');
  if (fields.length < 52) return null;
  const at = timestamp(fields[1], fields[2]);
  if (!at) return null;
  const event = fields[51] !== '' ? fields[51] : 'NONE';
  if (fields[34] === '') return { ...at, bg: null, event };
  // std::from_chars on unsigned: digits only, the whole field must be consumed.
  if (!/^\d+$/.test(fields[34])) return null;
  const bg = Number(fields[34]);
  if (bg > 0xffffffff) return null;
  return { ...at, bg, event };
}

export function parseSensorCsv(text) {
  // getline() splits on '\n' only; CR stays part of the last field, exactly as in C++.
  const lines = text.split('\n');
  const start = lines.findIndex(line => line.includes(';Sensor;'));
  if (start < 0) return [];
  // The line after the ";Sensor;" marker is the column header and is skipped.
  return lines.slice(start + 2).map(parseEntry).filter(Boolean);
}

// Same result as server/parser.mjs parseCsvText: sensor readings plus pump treatments.
export function parseCareLinkCsv(text) {
  if (typeof text !== 'string' || !text.includes(';Sensor;')) throw new Error('Fișierul nu este un export CSV de senzor CareLink.');
  const entries = parseSensorCsv(text);
  if (!entries.length) throw new Error('CSV-ul nu conține date valide în secțiunea Sensor.');
  return [...entries, ...parseTreatments(text)];
}
