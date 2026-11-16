import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { alignTreatmentMarkers } from './analytics.js';
import { chartSegments, sensorReason } from './data.js';

export default function Chart({ entries, ceiling, compact = false, endMinute = 1440, treatments = [], alignTreatments = true, activeAt, labelAt, intervals = [] }) {
  const [hover, setHover] = useState(null);
  const markers = useMemo(() => alignTreatments ? alignTreatmentMarkers(treatments) : treatments, [treatments, alignTreatments]);
  const id = useId().replaceAll(':', '');
  const frame = useRef(null);
  const [measured, setMeasured] = useState(1000);
  // One SVG unit equals one CSS pixel, so text and markers keep their size on narrow screens.
  useLayoutEffect(() => {
    if (compact || !frame.current) return;
    const observer = new ResizeObserver(([entry]) => setMeasured(Math.round(entry.contentRect.width)));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [compact]);
  const width = compact ? 220 : Math.max(280, measured);
  const height = compact ? 64 : Math.round(Math.min(560, Math.max(340, width * 0.52)));
  const margin = compact
    ? { left: 2, right: 2, top: 3, bottom: 3 }
    : { left: 46, right: 20, top: 28, bottom: 34 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const x = minute => margin.left + minute / endMinute * innerWidth;
  const floor = 0;
  const y = value => margin.top + (ceiling - value) / (ceiling - floor) * innerHeight;
  const segments = chartSegments(entries);
  const bands = [
    { name: 'high', top: margin.top, bottom: y(180) },
    { name: 'low', top: y(70), bottom: y(floor) },
  ];
  const tooltipWidth = Math.min(290, innerWidth);
  const tickCount = innerWidth < 420 ? 3 : 6;
  // The tooltip floats beside the guide line, below the insulin marker row, and flips near the right edge.
  const anchor = hover ? x(hover.markerMinute ?? hover.minute) : 0;
  const tooltipX = anchor + 14 + tooltipWidth > width - margin.right ? Math.max(margin.left, anchor - 14 - tooltipWidth) : anchor + 14;
  const tooltipY = margin.top + 36;

  function move(event) {
    // SVG coordinates also account for letterboxing on narrow screens.
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const minute = Math.max(0, Math.min(endMinute, (point.x - margin.left) / innerWidth * endMinute));
    const closest = entries.reduce((best, entry) => !best || Math.abs(entry.minute - minute) < Math.abs(best.minute - minute) ? entry : best, null);
    // In a gap without a CSV record, do not show a distant glucose reading.
    setHover(closest && Math.abs(closest.minute - minute) <= 7.5
      ? closest
      : { minute, time: `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(Math.floor(minute % 60)).padStart(2, '0')}`, bg: null, event: 'NONE' });
  }

  return <div ref={frame} className={compact ? 'mini-chart' : 'daily-chart'}>
    <svg viewBox={`0 0 ${width} ${height}`} role={compact ? 'img' : 'group'}
      aria-label="Glicemie în fereastra selectată: linie verde, arie galbenă peste 180 și roșie sub 70 mg/dL; gri pentru date lipsă"
      onPointerMove={compact ? undefined : move} onPointerLeave={() => setHover(current => current?.kind ? current : null)}
      onKeyDown={event => { if (event.key === 'Escape') setHover(null); }}>
      <defs>
        <clipPath id={`${id}-plot`}>
          <rect x={margin.left} y={margin.top} width={innerWidth} height={innerHeight} />
        </clipPath>
        {bands.map(band => <clipPath key={band.name} id={`${id}-${band.name}`}>
          <rect x={margin.left} y={band.top} width={innerWidth} height={band.bottom - band.top} />
        </clipPath>)}
        <linearGradient id={`${id}-fill`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--chart-green)', stopOpacity: 0.22 }} />
          <stop offset="1" style={{ stopColor: 'var(--chart-green)', stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      {!compact && <>
        <rect x={margin.left} y={y(180)} width={innerWidth} height={y(70) - y(180)} fill="var(--chart-range)" />
        {[50, 250, 350, ...Array.from({ length: Math.max(0, Math.floor(ceiling / 100) - 2) }, (_, i) => (i + 3) * 100)].filter(value => value <= ceiling).sort((a, b) => a - b).map(value => <g key={value}>
          <line className="grid-line" x1={margin.left} x2={width - margin.right} y1={y(value)} y2={y(value)} />
          <text className="axis-label" x={margin.left - 10} y={y(value) + 4} textAnchor="end">{value}</text>
        </g>)}
        {[70, 180].map(value => <g key={value}>
          <line className="threshold-line" style={{ stroke: `var(--reading-${value === 70 ? 'low' : 'high'})` }} x1={margin.left} x2={width - margin.right} y1={y(value)} y2={y(value)} />
          <text className="axis-label threshold-label" style={{ fill: `var(--reading-${value === 70 ? 'low' : 'high'})` }} x={margin.left - 10} y={y(value) + 4} textAnchor="end">{value}</text>
        </g>)}
        {Array.from({ length: tickCount + 1 }, (_, i) => i * endMinute / (60 * tickCount)).map(hour => <text className="axis-label" key={hour} x={x(hour * 60)} y={height - 8} textAnchor="middle">{labelAt ? labelAt(hour * 60) : `${String(Math.floor(hour)).padStart(2, '0')}:${String(Math.round(hour % 1 * 60)).padStart(2, '0')}`}</text>)}
      </>}
      {!compact && intervals.map(interval => <rect key={interval.id} data-episode-interval={interval.id}
        x={x(Math.max(0, interval.startMinute))} y={margin.top}
        width={Math.max(0, x(Math.min(endMinute, interval.endMinute)) - x(Math.max(0, interval.startMinute)))} height={innerHeight}
        fill={`var(--reading-${interval.type})`} opacity="0.09"><title>{interval.type === 'low' ? 'Hipo' : 'Hiper'} · episod susținut</title></rect>)}
      {entries.filter(entry => entry.bg === null).map((entry, index) => <rect key={`missing-${index}`}
        x={x(Math.max(0, entry.minute - 2.5))} y={margin.top} width={Math.max(1, innerWidth * Math.min(5, endMinute - entry.minute) / endMinute)} height={innerHeight}
        fill="#87938d" opacity="0.1"><title>{entry.time} · Fără glicemie · {sensorReason(entry)}</title></rect>)}
      <g clipPath={`url(#${id}-plot)`}>{segments.map((segment, index) => {
        const points = segment.map(entry => `${x(entry.minute)},${y(entry.bg)}`).join(' ');
        return <React.Fragment key={index}>
          {!compact && segment.length > 1 && <polygon points={`${x(segment[0].minute)},${y(floor)} ${points} ${x(segment.at(-1).minute)},${y(floor)}`} fill={`url(#${id}-fill)`} />}
          {['high', 'low'].map(name => {
            const baseline = y(name === 'high' ? 180 : 70);
            return <polygon key={name} points={`${x(segment[0].minute)},${baseline} ${points} ${x(segment.at(-1).minute)},${baseline}`}
              clipPath={`url(#${id}-${name})`} fill={name === 'high' ? '#ffca05' : '#ff303b'} opacity="0.65" />;
          })}
          <polyline className="glucose-line" style={{ color: 'var(--chart-green)' }}
            strokeWidth={compact ? 2 : 3} points={points} />
          {segment.length === 1 && <circle cx={x(segment[0].minute)} cy={y(segment[0].bg)} r={compact ? 1.7 : 3} fill="var(--chart-green)" />}
        </React.Fragment>;
      })}</g>
      {!compact && markers.map((event, index) => <g key={index}
        className={`treatment-marker treatment-${event.kind}`}
        transform={`translate(${x(event.markerMinute ?? event.minute)}, ${event.kind === 'meal' ? height - margin.bottom - 14 : margin.top + (event.kind === 'basal' ? 54 : 14)})`}
        tabIndex="0" role="button" aria-pressed={hover === event}
        aria-label={`${event.markerLabel ?? (event.kind === 'meal' ? 'Masă' : 'Insulină')} la ${event.time}`}
        onPointerMove={pointer => pointer.stopPropagation()}
        onClick={() => setHover(event)}
        onKeyDown={key => { if (key.key === 'Enter' || key.key === ' ') { key.preventDefault(); setHover(event); } }}>
        <rect x="-14" y="-22" width="28" height="44" fill="transparent" />
        <rect className="treatment-marker-bg" x="-14" y="-14" width="28" height="28" rx="9" />
        <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
          {event.kind === 'meal' ? <>
            <path d="M-7 -7v5a3 3 0 0 0 6 0v-5M-4 -7V8M6 -7C2 -5 2 1 6 1M6 -7V8" />
          </> : <>
            <path d="M-3 -8h6v3h-6zM-2 -5v3l-3 3v5a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V1L2 -2v-3M-5 2H5M0 3v3M-1.5 4.5h3" />
          </>}
        </g>
      </g>)}
      {hover && !compact && <g className="chart-hover" pointerEvents="none">
        {!hover.kind && <line className="hover-line" x1={x(hover.minute)} x2={x(hover.minute)} y1={margin.top} y2={height - margin.bottom} />}
        {!hover.kind && hover.bg !== null && hover.bg >= floor && <circle cx={x(hover.minute)} cy={y(hover.bg)} r="6" fill="var(--chart-green)" stroke="var(--surface)" strokeWidth="3" />}
        <foreignObject x={tooltipX} y={tooltipY} width={tooltipWidth} height="106">
          <div xmlns="http://www.w3.org/1999/xhtml" className="chart-tooltip" style={{ borderColor: `var(--reading-${hover.bg === null ? 'missing' : hover.bg < 70 ? 'low' : hover.bg > 180 ? 'high' : 'ok'})` }}>
            <span className="tooltip-time">{labelAt ? labelAt(hover.minute) : hover.time}</span>
            <strong style={{ color: `var(--reading-${hover.bg === null ? 'missing' : hover.bg < 70 ? 'low' : hover.bg > 180 ? 'high' : 'ok'})` }}>{hover.tooltipValue ?? (hover.kind === 'meal' ? `${hover.carbs} g glucide` : hover.kind === 'insulin' ? `${hover.units} U insulină` : hover.bg === null ? 'Fără glicemie' : `${hover.bg} mg/dL`)}</strong>
            {!hover.kind && activeAt && <span className="tooltip-reason">Insulină activă teoretică: {activeAt(hover.minute)?.toFixed(2) ?? '—'} U</span>}
            {hover.kind && <span className="tooltip-reason">{hover.tooltipDescription ?? (hover.kind === 'meal' ? 'Masă înregistrată' : 'Bolus administrat')}</span>}
            {!hover.kind && (hover.bg === null || hover.event !== 'NONE') && <span className="tooltip-reason">{sensorReason(hover)}</span>}
          </div>
        </foreignObject>
      </g>}
    </svg>
  </div>;
}
