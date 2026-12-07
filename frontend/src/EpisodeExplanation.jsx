import React, { useEffect, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { labelNames } from './annotation-labels.js';
import { ANNOTATION_REQUEST_TIMEOUT_MS } from './ai-timeouts.js';

const ADVANCED_KEY = 'ted-explanation-advanced';
const readAdvanced = () => { try { return localStorage.getItem(ADVANCED_KEY) === 'true'; } catch { return false; } };
const writeAdvanced = value => { try { localStorage.setItem(ADVANCED_KEY, String(value)); } catch { /* per-device convenience only */ } };
const minute = value => `${value > 0 ? '+' : ''}${value}`;
const SOURCE = { CONFIRMED: 'etichete confirmate', DRAFT: 'etichete din ciornă', CLASSIFIER: 'etichete propuse de clasificator', NONE: 'fără etichete' };
const ADVANCED_WARNING = 'Modul avansat afișează doze de insulină și timpi de așteptare calculați de un model AI local, care poate greși. '
  + 'Le folosești pe propria răspundere; verifică întotdeauna calculul și avertismentele. Activezi modul avansat?';

// AI narration of the open episode. The explanation is not saved and never changes labels.
export default function EpisodeExplanation({ document, dirty }) {
  const [advanced, setAdvanced] = useState(readAdvanced);
  const [result, setResult] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [showFacts, setShowFacts] = useState(false);
  useEffect(() => { setResult(null); setError(''); }, [document?.episode_id]);
  if (!document) return null;
  const facts = new Map((result?.facts || []).map(f => [f.id, f.text]));
  const cite = ids => ids?.length ? <span className="explanation-cite" title={ids.map(id => facts.get(id.replace(/[[\]\s]/g, '')) || `${id}: inexistent`).join('\n')}>{ids.map(id => id.replace(/[[\]\s]/g, '')).join(', ')}</span> : null;
  function toggleAdvanced(checked) {
    if (checked && !window.confirm(ADVANCED_WARNING)) return;
    setAdvanced(checked); writeAdvanced(checked); setResult(null);
  }
  async function explain() {
    setBusy(true); setError('');
    try { setResult(await carelinkRequest('/api/annotations/explain', { episode_id: document.episode_id, advanced }, undefined, ANNOTATION_REQUEST_TIMEOUT_MS)); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <section className="episode-explanation" aria-label="Explicația AI a episodului" aria-busy={busy}>
    <div className="model-suggestions-heading"><strong>Explicație AI</strong>
      <span className="carelink-help">model local · cronologie pe minute, context probabil, recomandări</span></div>
    <label className="explanation-mode"><input type="checkbox" checked={advanced} disabled={busy} onChange={e => toggleAdvanced(e.target.checked)} />
      Mod avansat: recomandări concrete (doze, timp de așteptare) · pe propria răspundere</label>
    <div className="annotation-actions">
      <button type="button" className="secondary-button" disabled={busy} onClick={explain}>{busy ? 'Se generează… (până la un minut)' : result ? 'Generează din nou' : 'Explică episodul'}</button>
    </div>
    {dirty && <p className="carelink-help">Explicația folosește ultima versiune salvată; modificările nesalvate nu sunt incluse.</p>}
    {error && <p className="carelink-help" role="alert">Explicația nu este disponibilă: {error}</p>}
    {result && <div className="explanation-body">
      <p className="carelink-help">{result.model} · {SOURCE[result.label_source]}{result.labels.length ? `: ${result.labels.map(l => labelNames[l] || l).join(', ')}` : ''}
        {result.examples.length > 0 && ` · ${result.examples.length} episoade similare (${result.examples.filter(e => e.same_patient).length} ale aceluiași pacient)`}
        {result.metrics?.total_ms ? ` · ${Math.round(result.metrics.total_ms / 1000)} s` : ''}</p>
      {result.warnings.length > 0 && <div className="explanation-warnings" role="note"><strong>Verifică:</strong><ul>{result.warnings.map(w => <li key={w}>{w}</li>)}</ul></div>}
      <h4>Ce s-a întâmplat</h4>
      <ol className="explanation-timeline">{result.result.cronologie.map((row, i) => <li key={i}>
        <span className="explanation-minutes">min {minute(row.de_la_min)}{row.pana_la_min !== row.de_la_min ? ` → ${minute(row.pana_la_min)}` : ''}</span>
        <span>{row.text} {cite(row.fapte)}</span></li>)}</ol>
      <h4>Context probabil</h4>
      <ul>{result.result.context_probabil.map((row, i) => <li key={i}>{row.text} {cite(row.fapte)}</li>)}</ul>
      {result.result.recomandari.length > 0 && <><h4>Recomandări</h4>
        <ul>{result.result.recomandari.map((row, i) => <li key={i}>{row.text} {cite(row.fapte)}</li>)}</ul></>}
      {result.advanced && result.result.doze_sugerate?.length > 0 && <><h4>Calcule propuse de AI</h4>
        <ul>{result.result.doze_sugerate.map((row, i) => <li key={i}>Masa de la min {minute(row.masa_la_min)}:
          {row.bolus_unitati !== null && <> bolus <strong>{row.bolus_unitati} U</strong></>}
          {row.asteptare_inainte_de_masa_min !== null && <> · așteptare <strong>{row.asteptare_inainte_de_masa_min} min</strong> înainte de masă</>}
          <br /><small>{row.calcul}</small></li>)}</ul></>}
      {result.advanced && <p className="carelink-help">Parametri folosiți: {result.parameters?.length ? result.parameters.map(p => `masa min ${minute(p.masa_la_min)}: ${p.carbohidrati_g} g / ${p.bolus_u ?? '?'} U${p.raport_setat_g_per_u ? `, raport setat 1:${p.raport_setat_g_per_u}` : ''}${p.sensibilitate_mg_dl_per_u ? `, ISF ${p.sensibilitate_mg_dl_per_u}` : ''}`).join('; ') : 'niciun parametru înregistrat'}.</p>}
      <button type="button" className="text-button" onClick={() => setShowFacts(v => !v)}>{showFacts ? 'Ascunde faptele' : `Arată faptele calculate (${result.facts.length})`}</button>
      {showFacts && <ul className="explanation-facts">{result.facts.map(f => <li key={f.id}><code>{f.id}</code> {f.text}</li>)}</ul>}
      <p className="carelink-help">Interpretare retrospectivă generată automat; nu este o decizie medicală. Explicația nu se salvează și nu modifică etichetele.</p>
    </div>}
  </section>;
}
