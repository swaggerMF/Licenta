import React, { useState } from 'react';
import { STANDALONE } from './platform.js';
import { readAiSettings, writeAiSettings } from './local-backend/ai-settings.js';
import { carelinkRequest } from './carelink-api.js';
import { MAX_MODEL_TIMEOUT_MS } from './ai-timeouts.js';

// Android only: Ollama cannot run on the phone, so the user can point to a computer on the same Wi-Fi.
function AiSettings() {
  const [settings, setSettings] = useState(readAiSettings);
  const [status, setStatus] = useState('');
  function change(patch) {
    const next = { ...settings, ...patch };
    setSettings(next);
    try { writeAiSettings(next); setStatus('Salvat pe acest dispozitiv.'); }
    catch { setStatus('Setările nu au putut fi salvate.'); }
  }
  return <div className="settings-group">
    <h3>Explicații AI (Ollama)</h3>
    <p>Telefonul nu rulează modelul. Poți folosi Ollama de pe un calculator din aceeași rețea Wi-Fi privată (adresă 192.168.x.x, 10.x.x.x sau 172.16–31.x.x). Datele episodului sunt trimise doar acelui calculator.</p>
    <div className="settings-row"><div><label htmlFor="ai-enabled">Folosește Ollama</label></div><input id="ai-enabled" type="checkbox" checked={settings.enabled} onChange={e => change({ enabled: e.target.checked })} /></div>
    <div className="settings-row"><div><label htmlFor="ai-endpoint">Adresa Ollama</label><p>Exemplu: http://192.168.1.10:11434</p></div><input id="ai-endpoint" type="url" inputMode="url" placeholder="http://192.168.1.10:11434" value={settings.endpoint} onChange={e => change({ endpoint: e.target.value.trim() })} /></div>
    <div className="settings-row"><div><label htmlFor="ai-model">Model</label><p>Numele unui model instalat, de ex. gemma4:e4b</p></div><input id="ai-model" type="text" placeholder="gemma4:e4b" autoCapitalize="off" autoCorrect="off" value={settings.model} onChange={e => change({ model: e.target.value.trim() })} /></div>
    <div className="settings-row"><div><label htmlFor="ai-timeout">Timp maxim</label></div><div className="duration-input"><input id="ai-timeout" type="number" min="1" max={MAX_MODEL_TIMEOUT_MS / 1000} value={Math.round(settings.timeoutMs / 1000)} onChange={e => change({ timeoutMs: Math.round(Number(e.target.value) * 1000) })} /><span>sec</span></div></div>
    <p className="settings-status" role="status">{status}</p>
  </div>;
}

function LocalData({ onCleared }) {
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState('');
  async function clear() {
    try { await carelinkRequest('/api/local/clear', {}); onCleared?.(); setStatus('Toate datele locale au fost șterse.'); }
    catch (error) { setStatus(error.message); }
    setConfirming(false);
  }
  return <div className="settings-group">
    <h3>Date pe acest telefon</h3>
    <p>Măsurătorile importate, adnotările și rezultatele AI sunt păstrate doar în stocarea privată a aplicației. Exporturile deja partajate se șterg separat.</p>
    {confirming ? <div className="annotation-actions"><button className="secondary-button" onClick={clear}>Confirmă ștergerea</button><button className="text-button" onClick={() => setConfirming(false)}>Anulează</button></div>
      : <button className="secondary-button" onClick={() => setConfirming(true)}>Șterge toate datele locale</button>}
    <p className="settings-status" role="status">{status}</p>
  </div>;
}

export function Settings({ hours, onHoursChange, storageError, onDataCleared }) {
  const valid = hours !== '' && Number(hours) > 0 && Number(hours) <= 24;
  return <section className="settings-page detail-panel" aria-labelledby="settings-title">
    <div className="panel-heading"><h2 id="settings-title">Setări</h2></div>
    <div className="settings-row"><div><label htmlFor="insulin-duration">Durata activă a insulinei</label><p>Folosită pentru estimarea insulinei active.</p></div><div className="duration-input"><input id="insulin-duration" type="number" min="0.1" max="24" step="any" placeholder="—" value={hours} aria-invalid={hours !== '' && !valid} aria-describedby="duration-status" onChange={e => onHoursChange(e.target.value)} /><span>ore</span></div></div>
    <p id="duration-status" className="settings-status" role="status">{hours === '' ? 'Introdu durata pentru a activa estimările.' : !valid ? 'Introdu o valoare mai mare de 0 și de cel mult 24 ore.' : storageError ? 'Salvat doar pentru această sesiune.' : 'Salvat automat pe acest dispozitiv.'}</p>
    {STANDALONE && <AiSettings />}
    {STANDALONE && <LocalData onCleared={onDataCleared} />}
    <a className="settings-link" href="#explicatii">Despre calcule și estimări →</a>
  </section>;
}

export function Explanations() {
  return <section className="settings-page detail-panel explanations" aria-labelledby="explanations-title">
    <div className="panel-heading"><h2 id="explanations-title">Despre date</h2></div>
    <article><h3>TIR și CV</h3><p>TIR este procentul măsurătorilor valide între 70 și 180 mg/dL, inclusiv. CV este deviația standard împărțită la medie, în procente. Datele lipsă sunt excluse; perioadele incomplete pot influența rezultatele.</p><p>Perioadele de 14 și 90 de zile se încheie în ziua selectată și includ ambele capete ale intervalului.</p></article>
    <article><h3>Episoade</h3><p>Episoadele sunt secvențe peste 180 sau sub 70 mg/dL. O valoare în interval, o valoare lipsă sau o pauză de peste 15 minute încheie secvența. Durata reprezintă intervalul observat, fără un prag minim. Episoadele care trec peste miezul nopții apar în ambele zile.</p><p>Fereastra inițială arată 90 de minute înainte și după debut; poți modifica ambele capete.</p></article>
    <article><h3>Mese și insulină</h3><p>Tacâmurile galbene marchează carbohidrații înregistrați, iar fiola albastră marchează bolusurile administrate. Apasă o iconiță pentru cantitate și oră.</p></article>
    <article><h3>Insulină activă teoretică</h3><p>Fiecare bolus înregistrat scade liniar până la zero pe durata introdusă în Setări. Estimarea însumează bolusurile încă active, inclusiv din ziua precedentă. Bolusurile extinse sunt considerate administrate la ora înregistrată.</p><p>Calculul exclude bazala și dozele neînregistrate. Nu reproduce algoritmul pompei și nu se folosește pentru dozare.</p></article>
  </section>;
}
