import React, { useMemo, useRef, useState } from 'react';
import Chart from './Chart.jsx';
import GlycemicAnalysis from './GlycemicAnalysis.jsx';
import { detectGlycemicEvents, eventDays } from './glycemic.js';
import { isAutomaticInsulinTotal, dayAt, glucoseReadings, stamp, summary, timeAt } from './analytics.js';
const DAY = 86400000;
const HOUR = 3600000;
const MAX_WINDOW_HOURS = 24;
const format = value => value == null ? '—' : `${value.toFixed(1)}%`;
function RangeBar({ data }) {
  const parts = [['low', 'Sub 70', data.low], ['ok', 'În interval', data.tir], ['high', 'Peste 180', data.high]];
  return <div className="range-bar" role="img" aria-label={parts.map(([, label, value]) => `${label}: ${format(value)}`).join(', ')}>
    <div className="range-track">{parts.map(([tone, , value]) => value > 0 && <i key={tone} className={`range-${tone}`} style={{ flexGrow: value }} />)}</div>
    <div className="range-legend" aria-hidden="true">{parts.map(([tone, label, value]) => <span key={tone} title={label}><i className={`range-${tone}`} />{label} <b>{Math.round(value)}%</b></span>)}</div>
  </div>;
}
function Metrics({ entries }) {
  const data = summary(entries);
  return <div className="detail-summary metric-summary"><span>În interval <strong>{format(data?.tir)}</strong></span><span>Variabilitate <strong>{format(data?.cv)}</strong></span><span>Medie <strong>{data ? Math.round(data.mean) : '—'} <small>mg/dL</small></strong></span>{data && <RangeBar data={data} />}</div>;
}
export function RangeSummary({ entries, selected }) {
  const [period, setPeriod] = useState('14');
  const [from, setFrom] = useState(selected);
  const [to, setTo] = useState(selected);
  const end = period === 'custom' ? to : selected;
  const start = period === 'custom' ? from : selected ? dayAt(Date.parse(`${selected}T00:00:00Z`) - (Number(period) - 1) * DAY) : '';
  const valid = start && end && start <= end;
  const filtered = useMemo(() => valid ? entries.filter(e => e.date >= start && e.date <= end) : [], [entries, start, end, valid]);
  return <section className="detail-panel insights"><div className="panel-heading"><h2>Rezumat pe perioadă</h2><label>Perioadă <select value={period} onChange={e => setPeriod(e.target.value)}><option value="14">14 zile</option><option value="90">90 zile</option><option value="custom">Personalizată</option></select></label></div><div className="insight-controls">{period === 'custom' ? <><label>De la <input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>Până la <input type="date" value={to} onChange={e => setTo(e.target.value)} /></label></> : <span>{start} – {end}</span>}</div>{valid ? <><Metrics entries={filtered} /><p className="carelink-help insight-help">{new Set(filtered.filter(e => !e.kind && e.bg > 0).map(e => e.date)).size} / {Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1} zile cu date</p></> : <p role="alert">Alege un interval valid.</p>}</section>;
}
export function DayInsights({ entries, selected, ceiling }) {
  const [episode, setEpisode] = useState(null);
  // Chart window around the episode, in epoch ms; extended an hour at a time.
  const [chartWindow, setChartWindow] = useState(null);
  const dialog = useRef(null);
  const base = Date.parse(`${selected}T00:00:00Z`);
  const readings = useMemo(() => glucoseReadings(entries), [entries]);
  const treatments = useMemo(() => entries.filter(e => e.kind && !isAutomaticInsulinTotal(e)).sort((a, b) => stamp(a) - stamp(b)), [entries]);
  const daily = readings.filter(e => e.date === selected);
  const dailyEvents = treatments.filter(e => e.date === selected);
  const dailyEpisodes = useMemo(() => detectGlycemicEvents(entries).events.filter(e => eventDays(e).includes(selected)).map(e => ({ ...e, id: e.event_id, type: e.type === 'HYPO' ? 'low' : 'high', start: Date.parse(e.start_at + 'Z'), end: Date.parse(e.end_at + 'Z'), min: e.min_glucose, max: e.max_glucose })), [entries, selected]);
  const position = (items, origin) => items.map(e => ({ ...e, minute: (stamp(e) - origin) / 60000 }));
  function openEpisode(item) {
    setEpisode(item);
    // At least 6 h of context, centered on the episode; long episodes keep 1 h on each side.
    const pad = Math.max(60 * 60000, (6 * 60 * 60000 - (item.end - item.start)) / 2);
    setChartWindow({ start: item.start - pad, end: item.end + pad, initialStart: item.start - pad, initialEnd: item.end + pad });
    dialog.current.showModal();
  }
  const start = chartWindow?.start, end = chartWindow?.end;
  const validWindow = Boolean(chartWindow);
  const extend = (field, hours) => setChartWindow(w => {
    const next = { ...w, [field]: w[field] + hours * HOUR };
    return next.end - next.start <= MAX_WINDOW_HOURS * HOUR ? next : w;
  });
  const span = validWindow ? (end - start) / HOUR : 0;
  const windowLabel = at => `${dayAt(at) === dayAt(episode.start) ? '' : `${dayAt(at).slice(5)} `}${timeAt(at)}`;
  const windowEvents = validWindow ? treatments.filter(e => stamp(e) >= start && stamp(e) <= end) : [];
  return <>
    <Metrics entries={daily} />
    <div className="plot-heading"><span>Profil glicemic</span><span>mg/dL · 24 ore</span></div>
    <Chart entries={position(daily, base)} ceiling={ceiling} treatments={position(dailyEvents, base)} intervals={dailyEpisodes.map(e => ({ id: e.id, type: e.type, startMinute: (e.start - base) / 60000, endMinute: (e.end - base) / 60000 }))} />
    <section className="daily-episodes" aria-labelledby="daily-episodes-title">
      <h2 id="daily-episodes-title">Episoadele zilei</h2><p className="carelink-help">Excursii susținute minimum 15 minute. Ore locale ale dispozitivului; fus orar necunoscut. Analiză retrospectivă, fără diagnostic.</p>
      {summary(daily) ? <div className="episode-groups">{[['high', 'Hiper'], ['low', 'Hipo']].map(([type, label]) => {
        const items = dailyEpisodes.filter(e => e.type === type);
        return <details className="episode-group" name={`episodes-${selected}`} key={type}>
          <summary><span className={`episode-dot episode-dot-${type}`} aria-hidden="true" /><span>{label}</span><span className="episode-count">{items.length}</span><svg className="episode-chevron" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg></summary>
          {items.length ? <div className="episode-rows">{items.map(e => <button className="episode-row" key={e.id} onClick={() => openEpisode(e)} aria-label={`${label}, ${timeAt(e.start)} – ${timeAt(e.end)}, deschide detaliile`}>
            <span className="episode-time">{timeAt(e.start)} – {timeAt(e.end)}</span>
            <span className="episode-duration">{Math.round((e.end - e.start) / 60000)} min</span>
            <span className="episode-extreme">{type === 'high' ? e.max : e.min} <small>mg/dL</small></span>
            <span className="episode-arrow" aria-hidden="true">→</span>
          </button>)}</div> : <p className="episode-empty">Niciun episod {label.toLowerCase()} în această zi.</p>}
        </details>;
      })}</div> : <p className="episode-empty">Nu există date pentru această zi.</p>}
    </section>
    <dialog ref={dialog} className="carelink-dialog episode-dialog"><div className="carelink-heading"><h2>{episode?.type === 'high' ? 'Episod de glicemie ridicată' : 'Episod de glicemie scăzută'}</h2><button className="secondary-button" onClick={() => dialog.current.close()}>Închide</button></div>{episode && <><p>Debut: {timeAt(episode.start)} · Nivel {episode.level} · {episode.min}–{episode.max} mg/dL</p>{validWindow && <><div className="episode-window" role="group" aria-label="Fereastra graficului">
      <button type="button" className="text-button" disabled={span + 1 > MAX_WINDOW_HOURS} onClick={() => extend('start', -1)}>‹ +1 h înainte</button>
      <span>{windowLabel(start)} – {windowLabel(end)}</span>
      <button type="button" className="text-button" disabled={span + 1 > MAX_WINDOW_HOURS} onClick={() => extend('end', 1)}>+1 h după ›</button>
      {(start !== chartWindow.initialStart || end !== chartWindow.initialEnd) && <button type="button" className="text-button" onClick={() => setChartWindow(w => ({ ...w, start: w.initialStart, end: w.initialEnd }))}>Resetează</button>}
    </div>
    <Chart key={`${start}-${end}`} entries={position(readings.filter(e => stamp(e) >= start && stamp(e) <= end), start)} ceiling={ceiling} endMinute={(end - start) / 60000} treatments={position(windowEvents, start)} labelAt={minute => `${dayAt(start + minute * 60000).slice(5)} ${timeAt(start + minute * 60000)}`} /></>}
    <GlycemicAnalysis key={episode.id} entries={entries} eventId={episode.id} /></>}</dialog>
  </>;
}
