import React, { useEffect, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { labelNames } from './annotation-labels.js';
import { analysisReasons, episodeComparison, contextTreatments } from './classifier-analysis.js';
import { studyLabel } from './replace-bg-episodes.js';
import EpisodeAnnotation from './EpisodeAnnotation.jsx';
import Chart from './Chart.jsx';
import { STANDALONE } from './platform.js';
import './training.css';
import './classifier.css';

const EMPTY = [];
const fmt = n => Number(n).toLocaleString('ro-RO', { maximumFractionDigits: 3, minimumFractionDigits: 3 });
const patientName = p => p?.replace('replace-bg-', '') || '—';
const runDate = r => new Date(r.created_at).toLocaleString('ro-RO');
const variantName = r => r.feature_set === 'per-type' ? 'model separat hiper/hipo, praguri per etichetă' : r.feature_set === 'bolus-curve' ? 'curbă înainte și după bolus' : r.feature_set === 'pre-bolus' ? 'curbă înainte de bolus' : 'model inițial';
const outcomeNames = { correct: 'Corectă', missed: 'Ratată · fals negativ', extra: 'În plus · fals pozitiv', absent: 'Absentă corect' };

export default function ClassifierLab() {
  const [runs, setRuns] = useState(null), [runId, setRunId] = useState(''), [data, setData] = useState(null);
  const [error, setError] = useState(''), [reload, setReload] = useState(0), [notes, setNotes] = useState({});
  const [selected, setSelected] = useState(''), [filter, setFilter] = useState('errors'), [label, setLabel] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { document.title = 'TeD · Analiza clasificatorului'; }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (STANDALONE) return;
    const controller = new AbortController();
    setError('');
    (async () => {
      await carelinkRequest('/api/carelink/status', undefined, controller.signal);
      const response = await carelinkRequest('/api/classifier/runs', undefined, controller.signal);
      setRuns(response.runs); setRunId(id => response.runs.some(r => r.run_id === id) ? id : response.runs[0]?.run_id || '');
    })().catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    setData(null); setSelected(''); setNotes({}); setError('');
    Promise.all([
      carelinkRequest('/api/classifier/run', { run_id: runId }, controller.signal),
      carelinkRequest('/api/classifier/reviews', { run_id: runId }, controller.signal),
    ]).then(([result, reviews]) => {
      if (controller.signal.aborted) return;
      setData(result); setNotes(reviews.notes); setLabel('');
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [runId, reload]);
  const report = data?.report;
  const rows = data?.predictions.map(p => episodeComparison(p, report.labels)) || [];
  const visible = rows.filter(r => (filter === 'all' || (filter === 'errors' && r.missed.length + r.extra.length > 0)
    || (filter === 'missed' && r.missed.length) || (filter === 'extra' && r.extra.length)
    || (filter === 'unreviewed' && (!notes[r.episode_id] || notes[r.episode_id].reason === 'unreviewed')))
    && (!label || r.rows.some(l => l.label === label && (l.actual || l.predicted))));
  const episode = visible.find(r => r.episode_id === selected) || visible[0];
  const previous = report && runs?.find(r => r.run_id === report.comparison?.previous_run && r.benchmark_sha256 === report.benchmark_sha256);
  return <main className="training-lab classifier-lab">
    <header className="lab-heading"><div><a className="lab-back" href="./training.html" aria-disabled={dirty} onClick={event => { if (dirty) event.preventDefault(); }}>← Laborator de date</a>
      <h1>Ce învață clasificatorul?</h1><p>Urmărește progresul. Înțelege erorile. Verifică adnotările.</p></div><span className="lab-badge">Evaluare pe participanți separați</span></header>
    {STANDALONE ? <p className="empty-state">Experimentele sunt disponibile în aplicația de pe calculator, unde sunt salvate modelele.</p> : <>
      <div className="lab-controls"><label className="lab-field">Experiment<select value={runId} disabled={dirty || !runs?.length} onChange={e => setRunId(e.target.value)}>
        {!runs?.length && <option value="">Niciun experiment încă</option>}
        {runs?.map(r => <option key={r.run_id} value={r.run_id}>{runDate(r)} · {r.train_episodes} episoade · {variantName(r)}</option>)}
      </select></label><button className="secondary-button" disabled={dirty} onClick={() => setReload(n => n + 1)}>Actualizează rezultatele</button></div>
      {error && <p className="error" role="alert">{error}</p>}
      {dirty && <p role="status">Salvează sau abandonează modificările înainte să schimbi episodul, experimentul sau pagina.</p>}
      {!error && (!runs || (runId && !data)) && <p role="status">Se citesc experimentele…</p>}
      {runs?.length === 0 && <div className="empty-state"><h2>Încă nu există un experiment</h2><p>Rulează evaluarea din terminal, apoi actualizează rezultatele.</p><code>python3 frontend/ml/experiments.py</code></div>}
      {report && <>
        <div className="classifier-split"><span><strong>{report.train_episodes}</strong> episoade de antrenare · participanții {report.train_patients.map(patientName).join(', ')}</span>
          <span><strong>{report.validation_episodes}</strong> episoade fixe de evaluare · participanții {report.validation_patients.map(patientName).join(', ')}</span>
          <span>Rezervați: {report.reserved_patients.map(patientName).join(', ') || 'niciunul'} · excluși din antrenare și evaluare</span></div>
        <section className="classifier-metrics" aria-label="Scorurile experimentului">
          {[
            ['macro_f1', 'Macro-F1', 'Fiecare etichetă are aceeași greutate.'],
            ['micro_f1', 'Micro-F1', 'Rezultatul global al predicțiilor de etichete.'],
            ['exact_match', 'Episoade complet corecte', 'Toate etichetele coincid, fără lipsuri sau adăugiri.'],
            ['top3_hit', 'Corect în primele 3', 'Cel puțin o etichetă aprobată apare printre primele 3 sugestii.'],
          ].filter(([key]) => report.classifier[key] != null).map(([key, name, help]) => <article key={key}><h2>{name}</h2><strong>{key === 'exact_match' ? `${Math.round(report.classifier[key] * report.validation_episodes)}/${report.validation_episodes}` : fmt(report.classifier[key])}</strong>
            {previous?.classifier[key] != null && <span className="classifier-delta">{report.classifier[key] > previous.classifier[key] ? '↑' : report.classifier[key] < previous.classifier[key] ? '↓' : '→'} {fmt(report.classifier[key] - previous.classifier[key])} față de rularea precedentă</span>}<p>{help}</p></article>)}
        </section>
        <p className="lab-muted">F1 este între 0 și 1; mai mare înseamnă mai bine. Diferențele sunt comparate doar pe aceeași evaluare. Nu dovedesc singure o îmbunătățire generală.</p>
        <details className="classifier-guide"><summary>Cum citesc rezultatele și ce fac după o corectură?</summary>
          <div className="classifier-guide-grid"><div><h3>Etichetă ratată</h3><p>Ai aprobat eticheta, dar scorul modelului este sub pragul etichetei. Este un fals negativ.</p></div>
            <div><h3>Etichetă în plus</h3><p>Modelul atribuie o etichetă care lipsește din adnotare. Este un fals pozitiv față de adnotarea folosită la evaluare.</p></div>
            <div><h3>Corectezi un episod de antrenare?</h3><p>Salvează și aprobă din nou, apoi reantrenează. Corectura intră în următorul model.</p></div>
            <div><h3>Corectezi un episod de evaluare?</h3><p>Rulările existente rămân neschimbate. Scriptul va cere un set nou de evaluare; compară modelele vechi și noi pe aceleași adnotări corectate.</p></div></div>
          <p>Scorurile modelului nu sunt probabilități calibrate. Nu modifica eticheta doar pentru a coincide cu modelul. O etichetă omisă poate face o predicție corectă să pară greșită.</p>
          <p>Participantul 2 a fost folosit în evaluarea exploratorie anterioară. Pentru un test final complet neatins, rezervă un participant nou înainte de a-l folosi la antrenare.</p>
        </details>
        <details className="classifier-guide"><summary>Rezultate pe etichete și comparații simple</summary>
          <p>Micro-F1 dacă prezicem mereu eticheta cea mai frecventă: <strong>{fmt(report.most_frequent_label_baseline.micro_f1)}</strong>. Modelul: <strong>{fmt(report.classifier.micro_f1)}</strong>.</p>
          <div className="classifier-table-scroll"><table><thead><tr><th>Etichetă</th><th>Exemple antrenare</th><th>Exemple evaluare</th><th>Precizie</th><th>Recall</th><th>F1</th></tr></thead><tbody>{report.labels.map(l => {
            const m = report.classifier.per_label[l]; return <tr key={l}><th scope="row">{labelNames[l] || l}</th><td>{report.training_label_support[l]}</td><td>{m.support}</td><td>{fmt(m.precision)}</td><td>{fmt(m.recall)}</td><td>{fmt(m.f1)}</td></tr>;
          })}</tbody></table></div><p className="lab-muted">Precizie: câte etichete prezise sunt corecte. Recall: câte dintre etichetele reale sunt găsite. F1 combină cele două. Etichetele fără exemple în evaluare au aici F1 = 0.</p>
          {!!report.unscored_new_training_labels?.length && <p>Etichete noi, neincluse în această evaluare: {report.unscored_new_training_labels.map(l => labelNames[l] || l).join(', ')}.</p>}
        </details>
        <section className="classifier-review"><header><h2>Analizează un episod</h2><p>Pornește de la grafic și context. Apoi verifică diferențele.</p></header>
          <div className="lab-controls"><label className="lab-field">Arată<select value={filter} disabled={dirty} onChange={e => { setFilter(e.target.value); setSelected(''); }}>
            <option value="errors">Episoade cu erori</option><option value="missed">Cu etichete ratate</option><option value="extra">Cu etichete în plus</option><option value="unreviewed">De analizat</option><option value="all">Toate episoadele</option></select></label>
            <label className="lab-field">Etichetă<select value={label} disabled={dirty} onChange={e => { setLabel(e.target.value); setSelected(''); }}><option value="">Toate etichetele</option>{report.labels.map(l => <option key={l} value={l}>{labelNames[l] || l}</option>)}</select></label><span className="lab-muted">{visible.length} din {rows.length} episoade</span></div>
          <div className="classifier-workspace"><nav className="classifier-episodes" aria-label="Episoade evaluate">{visible.map((r, index) => <button className="secondary-button" key={r.episode_id} disabled={dirty} aria-pressed={episode?.episode_id === r.episode_id} onClick={() => setSelected(r.episode_id)}>
            <strong>Episod {rows.findIndex(e => e.episode_id === r.episode_id) + 1} · Participant {patientName(r.patient_id)}</strong>
            <span>{r.missed.length} ratate · {r.extra.length} în plus</span><small>{analysisReasons[notes[r.episode_id]?.reason || 'unreviewed']}</small></button>)}</nav>
            {episode ? <EpisodeReview key={`${runId}:${episode.episode_id}`} episode={episode} runId={runId} savedNote={notes[episode.episode_id]}
              modelFeatures={data.validation_inputs?.rows.find(r => r.id === episode.episode_id)?.features}
              onDirtyChange={setDirty} onNoteSaved={value => setNotes(current => ({ ...current, [episode.episode_id]: value }))} />
              : <p className="empty-state">Niciun episod pentru filtrele alese.</p>}
          </div>
        </section>
        <footer className="classifier-footer"><strong>După un lot nou de adnotări</strong><p>Rulează din rădăcina proiectului, apoi apasă „Actualizează rezultatele”.</p><code>python3 frontend/ml/experiments.py</code><p className="lab-muted">Experiment: {report.run_id}</p></footer>
      </>}
    </>}
  </main>;
}

function EpisodeReview({ episode, runId, savedNote, onNoteSaved, onDirtyChange, modelFeatures }) {
  const [doc, setDoc] = useState(null), [error, setError] = useState(''), [editing, setEditing] = useState(false);
  const [reason, setReason] = useState(savedNote?.reason || 'unreviewed'), [note, setNote] = useState(savedNote?.note || '');
  const [noteDirty, setNoteDirty] = useState(false), [editorDirty, setEditorDirty] = useState(false), [saving, setSaving] = useState(false), [message, setMessage] = useState('');
  const [showAbsent, setShowAbsent] = useState(false);
  useEffect(() => { onDirtyChange(noteDirty || editorDirty || saving); return () => onDirtyChange(false); }, [noteDirty, editorDirty, saving, onDirtyChange]);
  useEffect(() => {
    const controller = new AbortController();
    carelinkRequest('/api/annotations/get', { episode_id: episode.episode_id }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setDoc(result.document); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [episode.episode_id]);
  async function saveNote() {
    setSaving(true); setMessage('');
    try { const value = await carelinkRequest('/api/classifier/review', { run_id: runId, episode_id: episode.episode_id, reason, note }); onNoteSaved(value); setNoteDirty(false); setMessage('Nota de analiză a fost salvată. Adnotarea episodului nu a fost modificată.'); }
    catch (e) { setMessage(e.message); } finally { setSaving(false); }
  }
  const currentLabels = doc?.annotations.filter(a => a.reviewed).map(a => a.label).sort();
  const changed = doc && (JSON.stringify(currentLabels) !== JSON.stringify([...episode.actual].sort()) || doc.annotation_status !== 'reviewed' || doc.linkage_status !== 'current');
  return <article className="classifier-detail">
    <h3>Participant {patientName(episode.patient_id)}{doc ? ` · ${studyLabel(doc.context.event.start_at)}` : ''}</h3>
    <p className="lab-muted">Etichetele de referință și scorurile sunt cele păstrate la rularea experimentului.</p>
    {error && <p className="error" role="alert">Grafic indisponibil: {error}</p>}
    {doc ? <><EpisodeChart doc={doc} /><p><strong>Explicația curentă:</strong> {doc.user_explanation.text || 'Nu există o explicație scrisă.'}</p></> : !error && <p role="status">Se încarcă graficul…</p>}
    {modelFeatures && <details className="classifier-guide" open><summary>Ce a măsurat modelul în jurul bolusului</summary>
      <p>Valorile păstrate la antrenare descriu forma curbei. Revenirea în banda ±30 mg/dL nu confirmă o doză potrivită sau momentul real al mesei.</p>
      <div className="classifier-table-scroll"><table><tbody>{[
        ['glucose_before_bolus', 'Ultima glicemie disponibilă înaintea bolusului', 'mg/dL'],
        ['pre_bolus_delta_30m', 'Schimbarea glicemiei în cele 30 min anterioare', 'mg/dL'],
        ['post_bolus_peak_rise_120m', 'Creșterea până la vârf în primele 2 ore', 'mg/dL'],
        ['post_bolus_time_to_peak_120m', 'Timp de la bolus până la vârf', 'min'],
        ['post_bolus_time_to_return_240m', 'Timp până la revenirea susținută în banda ±30', 'min'],
        ['post_bolus_end_delta_240m', 'Diferența față de glicemia inițială, la aproximativ 4 ore', 'mg/dL'],
      ].map(([key, name, unit]) => <tr key={key}><th scope="row">{name}</th><td>{modelFeatures[key] == null ? 'Necunoscut / neaplicabil' : `${Number(modelFeatures[key]).toLocaleString('ro-RO', { maximumFractionDigits: 1 })} ${unit}`}</td></tr>)}</tbody></table></div>
      <p className="lab-muted">Revenirea necesită cel puțin 15 minute observate în bandă după vârf. Fereastra urmărită este de 4 ore; datele lipsă și evoluția de după această fereastră nu sunt presupuse.</p>
    </details>}
    {doc && <details className="classifier-guide"><summary>Context înregistrat: mese, insulină și alte observații</summary>
      <p>{doc.missing_information?.join(' · ') || 'Verifică observațiile disponibile înainte să atribui o cauză.'}</p>
      {doc.context.observations.some(o => o.kind !== 'cgm')
        ? <ul>{doc.context.observations.filter(o => o.kind !== 'cgm').map(o => <li key={o.id}>{o.statement || `${o.kind}: ${o.value ?? 'necunoscut'}`}</li>)}</ul>
        : <p>Nu există alte observații înregistrate în acest context. Absența înregistrărilor nu dovedește absența meselor sau a insulinei.</p>}
    </details>}
    {changed && <p className="annotation-notice">Adnotarea curentă diferă de cea folosită la evaluare. Tabelul de mai jos păstrează rezultatul original. Etichete aprobate acum: {currentLabels.map(l => labelNames[l] || l).join(', ') || 'niciuna'}.</p>}
    <div className="classifier-table-scroll"><table><caption>Etichetele aprobate la evaluare versus predicția modelului · prag per etichetă</caption><thead><tr><th>Etichetă</th><th>Aprobată atunci</th><th>Scor model</th><th>Rezultat</th></tr></thead><tbody>
      {episode.rows.filter(r => showAbsent || r.outcome !== 'absent').map(r => <tr key={r.label}><th scope="row">{labelNames[r.label] || r.label}</th><td>{r.actual ? 'Da' : 'Nu'}</td><td>{fmt(r.score)} <span className="lab-muted">/ {fmt(r.threshold)}</span></td><td><span className={`classifier-outcome ${r.outcome}`}>{outcomeNames[r.outcome]}</span></td></tr>)}
    </tbody></table></div>
    <label className="classifier-checkbox"><input type="checkbox" checked={showAbsent} onChange={e => setShowAbsent(e.target.checked)} />Arată și etichetele absente corect</label>
    <section className="classifier-notes"><h4>Ce ai observat?</h4><p>Verifică: eticheta este completă? Modelul vede contextul necesar? Există exemple similare?</p>
      <fieldset disabled={saving}><label>Concluzia analizei<select value={reason} onChange={e => { setReason(e.target.value); setNoteDirty(true); }}>{Object.entries(analysisReasons).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label>Notă pentru acest experiment<textarea rows={3} maxLength={4000} value={note} placeholder="Ex.: am omis o etichetă; verific explicația și bolusul înregistrat." onChange={e => { setNote(e.target.value); setNoteDirty(true); }} /></label>
        <div className="annotation-actions"><button className="primary-button" disabled={!noteDirty} onClick={saveNote}>{saving ? 'Se salvează…' : 'Salvează analiza'}</button>
          {noteDirty && <button className="text-button" onClick={() => { setReason(savedNote?.reason || 'unreviewed'); setNote(savedNote?.note || ''); setNoteDirty(false); }}>Renunță la modificările notei</button>}</div>
      </fieldset>{message && <p role="status">{message}</p>}
    </section>
    {doc && <section className="classifier-correction"><h4>Ai găsit o etichetă lipsă?</h4><p>Editează adnotarea și aprobă din nou episodul. Acesta este un episod de evaluare: corectura va necesita o versiune nouă a setului fix.</p>
      <button className="secondary-button" disabled={editorDirty} onClick={() => setEditing(value => !value)}>{editing ? 'Închide editorul' : 'Verifică și corectează adnotarea'}</button>
      {editing && <EpisodeAnnotation entries={EMPTY} eventId={null} savedEpisodeId={episode.episode_id} sourceFormat="replace-bg"
        fixedIdentity={{ patient_id: doc.patient_id, source_dataset_id: doc.source_dataset_id }} onDirtyChange={setEditorDirty} onSaved={setDoc} />}
    </section>}
  </article>;
}

function EpisodeChart({ doc }) {
  const start = Date.parse(`${doc.context.window.start_at}Z`), end = Date.parse(`${doc.context.window.end_at}Z`);
  const minute = at => (Date.parse(`${at}Z`) - start) / 60000;
  const entries = doc.context.observations.filter(o => o.kind === 'cgm').map(o => ({ bg: o.value, minute: minute(o.at) }));
  const treatments = contextTreatments(doc.context);
  return <div className="classifier-chart"><p className="lab-muted">Graficul contextului salvat în baza curentă · zona colorată este episodul</p>
    <Chart entries={entries} ceiling={Math.max(400, ...entries.map(e => e.bg || 0))} endMinute={(end - start) / 60000}
      treatments={treatments} alignTreatments={false}
      intervals={[{ id: doc.episode_id, type: doc.episode_type === 'HYPO' ? 'low' : 'high', startMinute: minute(doc.context.event.start_at), endMinute: minute(doc.context.event.end_at) }]}
      labelAt={m => studyLabel(new Date(start + m * 60000).toISOString().slice(0, 19))} />
    <p className="lab-muted">{treatments.length
      ? 'Glucide jos · bolusuri sus · bazală pe rândul de sub bolusuri. Apasă un simbol pentru oră și cantitate. Marcajele păstrează orele înregistrate.'
      : 'Nu există înregistrări de insulină sau glucide în contextul salvat al acestui episod.'}</p>
  </div>;
}
