import { ANNOTATION_REQUEST_TIMEOUT_MS } from './ai-timeouts.js';
import React, { useEffect, useRef, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { studyLabel } from './replace-bg-episodes.js';

export default function AnnotationQueue({ dataset, disabled, revision, onOpen, onBusy }) {
  const [rows, setRows] = useState(null), [running, setRunning] = useState(false), [message, setMessage] = useState('');
  const stop = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; stop.current = true; }; }, []);
  const list = async () => {
    await carelinkRequest('/api/carelink/status');
    return (await carelinkRequest('/api/annotations/list', dataset ? { source_dataset_id: dataset } : {})).episodes;
  };
  useEffect(() => {
    if (!rows || running) return;
    let active = true;
    list().then(data => { if (active) setRows(data); }).catch(() => {});
    return () => { active = false; };
  }, [revision]);
  async function refresh() {
    setRunning(true); onBusy(true); setMessage('');
    try { setRows(await list()); } catch (e) { setMessage(e.message); }
    finally { setRunning(false); onBusy(false); }
  }
  async function generate() {
    stop.current = false; setRunning(true); onBusy(true);
    let completed = 0, failed = 0;
    try {
      const current = await list();
      const candidates = current.filter(r => r.status !== 'reviewed' && r.linkage_status === 'current' && !r.pending_suggestions).slice(0, 5);
      for (const row of candidates) {
        if (stop.current) break;
        setMessage(`Se pregătește propunerea ${completed + failed + 1} / ${candidates.length}…`);
        try {
          await carelinkRequest('/api/annotations/suggest', { episode_id: row.episode_id, revision: row.revision }, undefined, ANNOTATION_REQUEST_TIMEOUT_MS);
          completed++;
        } catch (e) {
          failed++; setMessage(`Generarea s-a oprit: ${e.message}`);
          // Do not repeat an unavailable model request for every episode.
          break;
        }
      }
      if (mounted.current) {
        setRows(await list());
        if (!failed) setMessage(`${completed} propuneri pregătite.${stop.current ? ' Generarea a fost oprită.' : ''} Niciun episod nu a fost aprobat automat.`);
      }
    } catch (e) { if (mounted.current) setMessage(e.message); }
    finally { if (mounted.current) { setRunning(false); onBusy(false); } }
  }
  const pending = rows?.filter(r => r.status !== 'reviewed') || [];
  return <section className="annotation-queue" aria-label="Coada de revizuire AI">
    <h4>Coada de revizuire AI</h4>
    <p className="carelink-help">Deschide episoadele dorite o dată pentru a le salva local. Pregătește apoi până la 5 propuneri pe rând și verifică-le aici. Nu este necesar să ajungi la 100 de exemple.</p>
    <div className="annotation-actions"><button className="secondary-button" disabled={disabled || running} onClick={refresh}>Arată episoadele de revizuit</button>
      <button className="secondary-button" disabled={disabled || running} onClick={generate}>Pregătește până la 5 propuneri</button>
      {running && <button className="text-button" onClick={() => { stop.current = true; setMessage('Oprire după cererea în curs…'); }}>Oprește după episodul curent</button>}
    </div>
    <p role="status">{message}</p>
    {rows && <><p>{pending.length} episoade neaprobate · {rows.filter(r => r.status === 'reviewed').length} aprobate</p>
      {!pending.length && <p>Nu există episoade în așteptare. Selectează și deschide alte episoade pentru a le adăuga.</p>}
      <ul className="annotation-queue-list">{pending.map(row => <li key={row.episode_id}>
        <span>{row.patient_id} · {row.time_axis === 'STUDY_RELATIVE' ? studyLabel(row.start_at) : row.start_at}</span>
        <span>{row.linkage_status !== 'current' ? 'Context de reverificat manual' : row.pending_suggestions ? 'Propunere de verificat' : 'Fără propunere'}</span>
        <button className="secondary-button" disabled={disabled || running} onClick={() => onOpen(row.episode_id)}>Revizuiește</button>
      </li>)}</ul></>}
  </section>;
}
