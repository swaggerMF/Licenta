import React, { useEffect, useState } from 'react';
import { ANNOTATION_TAXONOMY } from './annotation-schema.js';
import { labelNames } from './annotation-labels.js';
import Chart from './Chart.jsx';
import { studyLabel } from './replace-bg-episodes.js';

export default function AnnotationProposal({ document: doc, disabled, onReview, onDirtyChange }) {
  const batch = [...doc.suggestions].reverse().find(s => !(doc.suggestion_reviews || []).some(r => r.suggestion_id === s.suggestion_id)
    && s.explanation_text === doc.user_explanation.text);
  const [labels, setLabels] = useState(batch?.annotations || []);
  const [facts, setFacts] = useState(batch?.reported_facts || []);
  const [rationale, setRationale] = useState(batch?.rationale || '');
  const [confirmed, setConfirmed] = useState(false);
  const [edited, setEdited] = useState(false);
  useEffect(() => { onDirtyChange(edited); return () => onDirtyChange(false); }, [edited, onDirtyChange]);
  const edit = fn => { fn(); setEdited(true); setConfirmed(false); };
  if (doc.annotation_status === 'reviewed') return <div className="annotation-proposal"><strong>Episod aprobat</strong>
    {doc.ai_justification && <p>Justificare AI {doc.ai_justification.reviewed ? 'revizuită' : 'de reverificat'}: {doc.ai_justification.text}</p>}
    <p>Poți continua cu următorul episod din coadă.</p></div>;
  if (!batch) return null;
  const start = Date.parse(`${doc.context.window.start_at}Z`);
  const end = Date.parse(`${doc.context.window.end_at}Z`);
  const entries = doc.context.observations.filter(o => o.kind === 'cgm').map(o => ({ bg: o.value, minute: (Date.parse(`${o.at}Z`) - start) / 60000 }));
  const submit = decision => onReview({ episode_id: doc.episode_id, revision: doc.revision, suggestion_id: batch.suggestion_id,
    decision, confirm_review: confirmed, rationale, annotations: labels, reported_facts: facts });
  return <section className="annotation-proposal" aria-label="Revizuire propunere AI">
    <h4>Verifică propunerea AI</h4>
    <p className="carelink-help">{batch.example_references?.length || 0} exemple aprobate folosite · {batch.model_id}. Propunerea nu este încă aprobată.</p>
    <Chart entries={entries} ceiling={Math.max(400, ...entries.map(e => e.bg || 0))} endMinute={(end - start) / 60000}
      intervals={[{ id: doc.episode_id, type: doc.episode_type === 'HYPO' ? 'low' : 'high',
        startMinute: (Date.parse(`${doc.context.event.start_at}Z`) - start) / 60000,
        endMinute: (Date.parse(`${doc.context.event.end_at}Z`) - start) / 60000 }]}
      labelAt={minute => { const at = new Date(start + minute * 60000).toISOString().slice(0, 19);
        return doc.context.time_axis?.kind === 'STUDY_RELATIVE' ? studyLabel(at) : at.slice(11, 16); }} />
    <p><strong>Relatarea ta:</strong> {doc.user_explanation.text || 'Nu există o relatare pentru acest episod.'}</p>
    <fieldset disabled={disabled}>
      <label>Justificarea AI — poți corecta textul<textarea rows={4} maxLength={4000} value={rationale} onChange={e => edit(() => setRationale(e.target.value))} /></label>
      {labels.map((row, index) => <div className="annotation-item" key={index}>
        <label>Etichetă propusă<select value={row.label} onChange={e => edit(() => setLabels(rows => rows.map((r, i) => i === index
          ? { ...r, label: e.target.value, category: ANNOTATION_TAXONOMY.find(t => t.label === e.target.value).category } : r)))}>
          {ANNOTATION_TAXONOMY.map(t => <option key={t.label} value={t.label}>{labelNames[t.label]}</option>)}
        </select></label>
        <label>Motivul etichetei<textarea maxLength={2000} value={row.description} onChange={e => edit(() => setLabels(rows => rows.map((r, i) => i === index ? { ...r, description: e.target.value } : r)))} /></label>
        <ul>{row.evidence_references.map(id => <li key={id}>{doc.context.observations.find(o => o.id === id)?.statement}</li>)}</ul>
        <button className="text-button" onClick={() => edit(() => setLabels(rows => rows.filter((_, i) => i !== index)))}>Elimină eticheta propusă</button>
      </div>)}
      {facts.length > 0 && <div><h4>Fapte extrase din relatarea ta</h4>{facts.map((fact, i) => <div key={i}><p>{fact.text} — „{fact.quote}”</p>
        <button className="text-button" onClick={() => edit(() => setFacts(rows => rows.filter((_, index) => index !== i)))}>Elimină faptul propus</button></div>)}</div>}
      {doc.annotations.length > 0 && <p className="annotation-notice">Aprobarea înlocuiește cele {doc.annotations.length} etichete din ciornă cu etichetele afișate mai sus. Versiunea veche rămâne în istoric.</p>}
      <label><input type="checkbox" checked={confirmed} onChange={e => { setConfirmed(e.target.checked); setEdited(true); }} />Am verificat toate etichetele, faptele și justificarea afișate. Aprobarea nu confirmă o cauză medicală.</label>
      <div className="annotation-actions">
        <button className="primary-button" disabled={!confirmed || !labels.length || !rationale.trim() || doc.linkage_status !== 'current'} onClick={() => submit('approved')}>Aprobă propunerea și salvează</button>
        <button className="secondary-button" onClick={() => submit('rejected')}>Respinge propunerea</button>
        {edited && <button className="text-button" onClick={() => { setLabels(batch.annotations); setFacts(batch.reported_facts); setRationale(batch.rationale || ''); setConfirmed(false); setEdited(false); }}>Renunță la editările propunerii</button>}
      </div>
    </fieldset>
  </section>;
}
