import { CLASSIFICATION_REQUEST_TIMEOUT_MS } from './ai-timeouts.js';
import React, { useEffect, useMemo, useState } from 'react';
import { detectGlycemicEvents, extractEventContext, deterministicLabels, TAXONOMY } from './glycemic.js';
import { carelinkRequest } from './carelink-api.js';
import EpisodeAnnotation from './EpisodeAnnotation.jsx';
const AI_ERRORS = {
  model_timeout: 'Modelul local a depășit timpul de așteptare. Reîncearcă după încărcare sau folosește un model local mai mic.',
  ollama_unreachable: 'Nu pot contacta Ollama. Verifică dacă serviciul local este pornit.',
  model_not_installed: 'Modelul configurat nu este instalat în Ollama. Verifică GLYCEMIC_MODEL și ollama list.',
  model_memory: 'Ollama nu are suficientă memorie pentru model. Închide aplicații sau alege un model mai mic.',
  context_too_large: 'Contextul episodului depășește limita locală. Analiza AI nu a fost trimisă sau a fost respinsă.',
  local_model_required: 'Configurarea cere un model instalat local. Verifică variabilele GLYCEMIC.',
  ollama_request_failed: 'Ollama a respins cererea. Verifică jurnalul serviciului local.',
  model_output_truncated: 'Modelul nu a terminat răspunsul în limita de generare.',
  invalid_selection: 'Modelul a ales dovezi nevalide. Rezultatul a fost respins.',
  invalid_evidence: 'Dovezile modelului nu susțin etichetele. Rezultatul a fost respins.',
  invalid_schema: 'Modelul a returnat un format nevalid. Rezultatul a fost respins.',
  invalid_explanation: 'Explicația nu este susținută de dovezile citate. Rezultatul a fost respins.',
  invalid_abstention: 'Rezultatul conține o abținere inconsistentă. Rezultatul a fost respins.',
  invalid_hypothesis: 'Modelul a returnat o ipoteză nepermisă. Rezultatul a fost respins.',
  malformed_json: 'Modelul nu a returnat JSON valid.',
};
export default function GlycemicAnalysis({ entries, eventId }) {
  const context = useMemo(() => {
    const event = detectGlycemicEvents(entries).events.find(e => e.event_id === eventId);
    return event ? extractEventContext(entries, event) : null;
  }, [entries, eventId]);
  const [result, setResult] = useState(null), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [status, setStatus] = useState('accepted'), [labels, setLabels] = useState([]), [notes, setNotes] = useState('');
  useEffect(() => { setResult(null); setLabels(context ? deterministicLabels(context) : []); setMessage(''); }, [context]);
  async function analyze() {
    setBusy(true); setMessage('');
    try {
      await carelinkRequest('/api/carelink/status');
      const response = await carelinkRequest('/api/glycemic/classify', { entries, event_id: eventId }, undefined, CLASSIFICATION_REQUEST_TIMEOUT_MS);
      setResult(response); setLabels(response.classification.labels);
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  async function review(event) {
    event.preventDefault(); setBusy(true);
    try {
      await carelinkRequest('/api/glycemic/review', { cache_key: result.cache_key, event_id: eventId, status, labels: status === 'accepted' ? result.classification.labels : status === 'rejected' ? [] : labels, notes });
      setMessage('Revizuire salvată separat de predicție.');
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  if (!context) return <p>Episodul nu mai este disponibil.</p>;
  const classification = result?.classification;
  return <section className="glycemic-analysis" aria-label="Context retrospectiv">
    <h3>Context retrospectiv</h3>
    <p>{(classification?.labels || deterministicLabels(context)).join(' · ') || 'Date insuficiente'}</p>
    <p className="carelink-help">Asocierile nu confirmă o cauză. Ora mesei, acoperirea datelor pompei și livrarea SmartGuard sunt necunoscute.</p>
    <details><summary>Observații înregistrate și date lipsă</summary>
      <ul>{context.observations.filter(o => o.kind !== 'cgm').map(o => <li key={o.id}>{o.statement}</li>)}</ul>
      <p>{context.observations.every(o => o.kind === 'cgm') ? 'Nicio înregistrare bolus/carbohidrați în fereastră; acoperirea este necunoscută.' : 'Carbohidrații înregistrați nu confirmă consumul sau începutul mesei.'}</p>
      <p>Câmpuri indisponibile: {context.missing_fields.join(', ')}</p>
      <ul>{context.unknown_intervals.map((gap, i) => <li key={i}>{gap.start_at} – {gap.end_at}: {gap.reason}</li>)}</ul>
    </details>
    <button className="secondary-button" disabled={busy} onClick={analyze}>{busy ? 'Se procesează…' : 'Analizează local / pregătește revizuirea'}</button>
    <p role="status">{message || (result ? result.status === 'available' ? `Model: ${classification.model_id}${result.cached ? ' · rezultat din cache' : ''}` : result.status === 'disabled' ? 'AI dezactivat. Sunt afișate regulile deterministe.' : `${AI_ERRORS[result.diagnostic] || 'AI indisponibil.'} Sunt afișate regulile deterministe. (${result.diagnostic || 'model_unavailable'})` : 'AI local opțional; analiza pornește doar la cerere.')}</p>
    {classification && <>
      <details><summary>Dovezi verificate</summary><ul>{classification.evidence.map(e => <li key={e.observation_id}><q>{e.statement}</q><small> [{e.observation_id}]</small></li>)}</ul></details>
      {classification.possible_explanations?.length > 0 && <section aria-label="Explicații posibile"><h4>Explicații posibile</h4>{classification.possible_explanations.map(explanation => <div key={explanation.code}>
        <p><strong>NECONFIRMAT:</strong> {explanation.statement}</p>
        <ul>{explanation.evidence.map(e => <li key={e.observation_id}><q>{e.statement}</q><small> [{e.observation_id}]</small></li>)}</ul>
        <p>Informații lipsă: {explanation.missing_evidence.join(', ')}</p>
      </div>)}</section>}
      {classification.abstention_reason && <p>{classification.abstention_reason}</p>}
      <form onSubmit={review} className="glycemic-review">
        <label>Revizuire <select aria-label="Revizuire" value={status} onChange={e => setStatus(e.target.value)}><option value="accepted">Acceptat</option><option value="corrected">Corectat</option><option value="rejected">Respins</option></select></label>
        {status === 'corrected' && <fieldset><legend>Etichete corectate</legend>{TAXONOMY.map(label => <label key={label}><input type="checkbox" checked={labels.includes(label)} onChange={e => setLabels(e.target.checked ? [...labels, label] : labels.filter(l => l !== label))} />{label}</label>)}</fieldset>}
        <label>Note <textarea maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
        <button className="secondary-button" disabled={busy}>Salvează revizuirea</button>
      </form>
    </>}
    <EpisodeAnnotation key={eventId} entries={entries} eventId={eventId} />
  </section>;
}
