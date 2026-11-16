import React, { useEffect, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { labelNames } from './annotation-labels.js';
import { ANNOTATION_TAXONOMY } from './annotation-schema.js';

const percent = value => `${Math.round(value * 100)}%`;
const known = label => ANNOTATION_TAXONOMY.some(row => row.label === label);

// Approve/reject review of classifier suggestions. Accepting only adds a label to the
// draft; the episode is saved as reviewed only through the editor's approval button.
export default function ModelSuggestions({ document, selected, disabled, onAccept, onAcceptAndApprove }) {
  const [result, setResult] = useState(null), [rejected, setRejected] = useState([]), [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setResult(null); setRejected([]); setError('');
    if (!document || document.annotation_status === 'reviewed') return undefined;
    carelinkRequest('/api/annotations/model-suggestions', { episode_id: document.episode_id })
      .then(value => { if (active) setResult(value); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [document?.episode_id, document?.annotation_status]);
  if (!document || document.annotation_status === 'reviewed') return null;
  if (error) return <p className="carelink-help">Sugestiile modelului nu sunt disponibile: {error}</p>;
  if (!result) return <p className="carelink-help">Se încarcă sugestiile modelului…</p>;
  if (!result.available) return <p className="carelink-help">{result.reason}</p>;
  const rows = result.suggestions.filter(row => known(row.label) && !rejected.includes(row.label));
  const pending = rows.filter(row => !selected.includes(row.label));
  const proposed = pending.filter(row => row.suggested);
  const annotation = row => ({ label: row.label, description: `Propusă de clasificator (${result.run_id}, scor ${row.probability.toFixed(2)}, prag ${row.threshold})` });
  return <section className="model-suggestions" aria-label="Sugestiile modelului">
    <div className="model-suggestions-heading"><strong>Sugestiile modelului</strong>
      <span className="carelink-help">antrenat pe {result.train_episodes} episoade · acceptă (✓) sau respinge (✗)</span></div>
    {pending.length === 0 ? <p className="carelink-help">Nu mai sunt sugestii de verificat.</p> : <ul>
      {pending.map(row => <li key={row.label} className={row.suggested ? 'is-proposed' : 'is-alternative'}>
        <span className="model-suggestion-name">{labelNames[row.label] || row.label}</span>
        <span className="model-suggestion-score" title={`Scor ${row.probability.toFixed(3)}; prag ${row.threshold}`}>
          <span style={{ width: percent(Math.min(1, row.probability)) }} /></span>
        <span className="model-suggestion-tag">{row.suggested ? 'propusă' : 'alternativă'} · {percent(row.probability)}</span>
        <button type="button" disabled={disabled} aria-label={`Acceptă ${labelNames[row.label] || row.label}`} onClick={() => onAccept([annotation(row)])}>✓</button>
        <button type="button" disabled={disabled} aria-label={`Respinge ${labelNames[row.label] || row.label}`} onClick={() => setRejected(list => [...list, row.label])}>✗</button>
      </li>)}
    </ul>}
    {proposed.length > 0 && <div className="annotation-actions">
      <button type="button" className="secondary-button" disabled={disabled} onClick={() => onAccept(proposed.map(annotation))}>Acceptă propunerile ({proposed.length})</button>
      <button type="button" className="primary-button" disabled={disabled} onClick={() => onAcceptAndApprove(proposed.map(annotation))}>Acceptă propunerile și aprobă</button>
    </div>}
    <p className="carelink-help">Scorurile nu sunt probabilități calibrate. Respinge orice nu vezi în grafic; etichetele acceptate rămân marcate ca propuse de model.</p>
  </section>;
}
