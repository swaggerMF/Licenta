import React, { useEffect, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { labelNames } from './annotation-labels.js';
import { ANNOTATION_REQUEST_TIMEOUT_MS } from './ai-timeouts.js';
import './annotations.css';

const ADVANCED_KEY = 'ted-explanation-advanced';
const readAdvanced = () => { try { return localStorage.getItem(ADVANCED_KEY) === 'true'; } catch { return false; } };
const writeAdvanced = value => { try { localStorage.setItem(ADVANCED_KEY, String(value)); } catch { /* per-device convenience only */ } };
const SOURCE = { CONFIRMED: 'etichete confirmate', DRAFT: 'etichete din ciornă', CLASSIFIER: 'etichete propuse de clasificator', NONE: 'fără etichete' };
const DIAGNOSIS_TITLE = { CONFIRMED: 'Cauza (etichetele tale)', DRAFT: 'Cauza (etichete neaprobate)', CLASSIFIER: 'Cauza găsită de clasificator' };
const ADVANCED_WARNING = 'Modul avansat afișează doze de insulină și timpi de așteptare calculați de un model AI local, care poate greși. '
  + 'Le folosești pe propria răspundere; verifică întotdeauna calculul și avertismentele. Activezi modul avansat?';

// AI narration of one episode. The explanation is not saved and never changes labels.
// Annotated episodes use { episode_id }; personal CareLink episodes send the loaded entries instead.
export default function EpisodeExplanation({ path = '/api/annotations/explain', body, resetKey, dirty = false }) {
  const [advanced, setAdvanced] = useState(readAdvanced);
  const [result, setResult] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { setResult(null); setError(''); }, [resetKey]);
  if (!body) return null;
  function toggleAdvanced(checked) {
    if (checked && !window.confirm(ADVANCED_WARNING)) return;
    setAdvanced(checked); writeAdvanced(checked); setResult(null);
  }
  async function explain() {
    setBusy(true); setError('');
    try {
      await carelinkRequest('/api/carelink/status'); // establishes the local session cookie
      setResult(await carelinkRequest(path, { ...body, advanced }, undefined, ANNOTATION_REQUEST_TIMEOUT_MS)); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <section className="episode-explanation" aria-label="Explicația AI a episodului" aria-busy={busy}>
    <div className="explanation-bar">
      <strong>Explicație AI</strong>
      <label className="explanation-mode" title="Doze și timp de așteptare calculate de AI, pe propria răspundere">
        <input type="checkbox" checked={advanced} disabled={busy} onChange={e => toggleAdvanced(e.target.checked)} />Mod avansat</label>
      <button type="button" className="secondary-button" disabled={busy} onClick={explain}>{busy ? 'Se generează…' : result ? 'Generează din nou' : 'Explică episodul'}</button>
    </div>
    {dirty && <p className="carelink-help">Folosește ultima versiune salvată.</p>}
    {error && <p className="carelink-help" role="alert">Explicația nu este disponibilă: {error}</p>}
    {result && <div className="explanation-body">
      {result.warnings.length > 0 && <div className="explanation-warnings" role="note"><strong>Verifică:</strong> {result.warnings.join(' ')}</div>}
      <h4>Ce s-a întâmplat</h4>
      <ol className="explanation-timeline">{result.story.map((row, i) => <li key={i} className={row.treatment ? 'is-treatment' : undefined}>
        <span className="explanation-minutes">{row.at}</span><span>{row.text}</span></li>)}</ol>
      {result.diagnosis?.length > 0 && <p className="explanation-diagnosis"><strong>{DIAGNOSIS_TITLE[result.label_source]}:</strong> {result.diagnosis.map(d =>
        `${labelNames[d.label] || d.label}${result.label_source === 'CLASSIFIER' && d.probability !== null ? ` (${Math.round(d.probability * 100)}%${d.confidence === 'slabă' ? ', incert' : ''})` : ''}`).join(' · ')}</p>}
      <h4>De ce</h4>
      <ul>{result.result.de_ce.map((text, i) => <li key={i}>{text}</li>)}</ul>
      {result.result.recomandari.length > 0 && <><h4>Recomandări</h4>
        <ul>{result.result.recomandari.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
      {result.advanced && result.result.doze_sugerate?.length > 0 && <><h4>Doze propuse</h4>
        <ul>{result.result.doze_sugerate.map((row, i) => <li key={i} title={row.calcul}>Masa de la {row.ora_mesei}:
          {row.bolus_unitati !== null && <> <strong>{row.bolus_unitati} U</strong></>}
          {row.asteptare_inainte_de_masa_min !== null && <>, așteptare <strong>{row.asteptare_inainte_de_masa_min} min</strong></>}</li>)}</ul></>}
      <details className="explanation-details"><summary>Detalii</summary>
        <p>{result.model} · {SOURCE[result.label_source]}{result.labels.length ? `: ${result.labels.map(l => labelNames[l] || l).join(', ')}` : ''}
          {result.examples.length > 0 && ` · ${result.examples.length} episoade similare`}{result.metrics?.total_ms ? ` · ${Math.round(result.metrics.total_ms / 1000)} s` : ''}</p>
        {result.advanced && <>{result.result.doze_sugerate?.map((row, i) => <p key={i}>Calcul: {row.calcul}</p>)}
          <p>Parametri: {result.parameters?.length ? result.parameters.map(p => `masa de la ${p.ora_masa}: ${p.carbohidrati_g} g / ${p.bolus_u ?? '?'} U${p.raport_setat_g_per_u ? `, raport 1:${p.raport_setat_g_per_u}` : ''}${p.sensibilitate_mg_dl_per_u ? `, ISF ${p.sensibilitate_mg_dl_per_u}` : ''}`).join('; ') : 'niciunul înregistrat'}.</p></>}
        {result.diagnosis?.some(d => d.evidence.length) && <><strong>Pe ce s-a bazat clasificatorul</strong><ul className="explanation-facts">{result.diagnosis.filter(d => d.evidence.length).map(d =>
          <li key={d.label}>{labelNames[d.label] || d.label}: {d.evidence.join('; ')}</li>)}</ul></>}
        {result.signals?.length > 0 && <><strong>Semnale calculate</strong><ul className="explanation-facts">{result.signals.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
        {result.meals.length > 0 && <><strong>Mesele</strong><ul className="explanation-facts">{result.meals.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
        <p>Cronologia și analiza meselor sunt calculate exact; cauza vine de la clasificator (care poate greși), iar „De ce” și recomandările sunt scrise de AI. Nu se salvează.</p>
      </details>
    </div>}
  </section>;
}
