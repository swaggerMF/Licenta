import React, { useEffect, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';

export default function ParticipantAnnotationCount({ participant, editing }) {
  const [count, setCount] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (editing) return;
    let active = true;
    let controller;
    async function refresh() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      try {
        await carelinkRequest('/api/carelink/status', undefined, request.signal);
        const { episodes } = await carelinkRequest('/api/annotations/list',
          { source_dataset_id: 'replace-bg' }, request.signal);
        if (!active || request.signal.aborted) return;
        setCount(episodes.filter(row => row.patient_id === `replace-bg-${participant}` && row.status === 'reviewed').length);
        setFailed(false);
      } catch {
        if (active && !request.signal.aborted) { setFailed(true); setCount(null); }
      }
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; controller?.abort(); window.removeEventListener('focus', refresh); };
  }, [participant, editing, retry]);

  return <div className="lab-annotation-count" role="status" aria-live="polite">
    <span className="lab-annotation-count-label">Episoade aprobate · Participant {participant}</span>
    {failed ? <span>Număr indisponibil. <button className="text-button" onClick={() => setRetry(value => value + 1)}>Reîncearcă</button></span>
      : <span><strong>{count === null ? '…' : count.toLocaleString('ro-RO')}</strong> <span className="lab-muted">{count === null ? 'Se încarcă…' : 'în toate zilele'}</span></span>}
  </div>;
}
