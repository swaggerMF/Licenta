import React, { useEffect, useMemo, useRef, useState } from 'react';
import Chart from './Chart.jsx';
import EpisodeAnnotation from './EpisodeAnnotation.jsx';
import ParticipantAnnotationCount from './ParticipantAnnotationCount.jsx';
import { studyLabel, studyTime } from './replace-bg-episodes.js';
const EMPTY = [];
import { stats } from './data.js';
import { trainingCsv, treatmentCsv, selectGlucoseDay } from './replace-bg.js';
import { saveTextFile } from './save-file.js';
import './training.css';

export default function TrainingLab() {
  const worker = useRef(null), request = useRef(0), fileInput = useRef(null);
  const [dataset, setDataset] = useState(null);
  const [filename, setFilename] = useState('');
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [participant, setParticipant] = useState('');
  const [day, setDay] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [selectedEpisode, setSelectedEpisode] = useState(null);
  const [episodeLoading, setEpisodeLoading] = useState(false);
  const [annotationDirty, setAnnotationDirty] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const episodeRequest = useRef(0);
  const selection = useRef({ participant: '', day: '' });
  selection.current = { participant, day };
  useEffect(() => { document.title = 'TeD · Laborator de date'; return () => worker.current?.terminate(); }, []);
  const days = useMemo(() => dataset?.participants.find(item => item.id === participant)?.days || [], [dataset, participant]);
  const dayIndex = days.findIndex(item => String(item.day) === String(day));
  const dayNavigationDisabled = annotationDirty || episodeLoading || busy || progress !== null;
  function moveDay(offset) {
    if (dayNavigationDisabled) return;
    const next = days[dayIndex + offset];
    if (dayIndex >= 0 && next) setDay(String(next.day));
  }
  useEffect(() => {
    if (!dataset || day === '' || progress !== null) return;
    const requestId = ++request.current;
    setResult(null); setBusy(true); setSelectedEpisode(null); setEpisodeLoading(false); episodeRequest.current++;
    worker.current.postMessage({ type: 'day', participant, day: Number(day), requestId });
  }, [dataset, participant, day, progress]);
  const entries = result?.entries || [];
  const treatments = result?.treatments || [];
  const chartTreatments = useMemo(() => (result?.treatments || []).map(row => ({
    ...row,
    kind: row.kind === 'bolus' ? 'insulin' : row.kind,
    markerLabel: row.kind === 'meal' ? 'Masă (carbohidrați declarați)' : row.kind === 'basal' ? 'Insulină bazală' : 'Bolus',
    tooltipValue: row.kind === 'bolus' ? (row.units === null ? 'Cantitate necunoscută' : `${Number(row.units.toFixed(4))} U insulină`) : treatmentValue(row),
    tooltipDescription: row.kind === 'meal' ? 'CarbInput declarat · unitate sursă neconfirmată' : row.kind === 'basal' ? `Început bazală · ${row.type}` : `Componente înregistrate · ${row.type}`,
  })), [result]);
  const summary = useMemo(() => stats(entries), [entries]);
  const ceiling = useMemo(() => entries.reduce((max, row) => Math.max(max, row.bg ?? 0), 400), [entries]);

  function chooseEpisode(eventId) {
    setSelectedEpisode(null); setEpisodeLoading(true); setError(''); setShowArchive(false);
    worker.current.postMessage({ type: 'episode-context', participant, eventId, requestId: `episode-${++episodeRequest.current}` });
  }
  const episodeIntervals = useMemo(() => (result?.episodes || []).map(event => ({
    id: event.event_id, type: event.type === 'HYPO' ? 'low' : 'high',
    startMinute: (studyTime(event.start_at).day - Number(day)) * 1440 + Number(event.start_at.slice(11,13)) * 60 + Number(event.start_at.slice(14,16)),
    endMinute: (studyTime(event.end_at).day - Number(day)) * 1440 + Number(event.end_at.slice(11,13)) * 60 + Number(event.end_at.slice(14,16)),
  })), [result, day]);
  function clear() {
    worker.current?.terminate(); worker.current = null; request.current++; episodeRequest.current++; setSelectedEpisode(null); setEpisodeLoading(false);
    setDataset(null); setResult(null); setFilename(''); setProgress(null); setError(''); setBusy(false); setParticipant(''); setDay('');
  }
  function importFile(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    request.current++; episodeRequest.current++; setSelectedEpisode(null); setEpisodeLoading(false); setResult(null); setError(''); setBusy(false); setFilename(files.map(file => file.name).join(', ')); setProgress(0);
    const next = worker.current || new Worker(new URL('./replace-bg.worker.js', import.meta.url), { type: 'module' });
    worker.current = next;
    next.onmessage = ({ data }) => {
      if (worker.current !== next) return;
      if (data.type === 'progress') { setProgress(data.progress); if (data.filename) setFilename(data.filename); }
      if (data.type === 'indexed') {
        setProgress(null); setDataset(data);
        const selected = selectGlucoseDay(data.participants, selection.current.participant, selection.current.day);
        setParticipant(selected.participant); setDay(selected.day);
      }
      if (data.type === 'episode-context' && data.requestId === `episode-${episodeRequest.current}`) { setSelectedEpisode(data); setEpisodeLoading(false); }
      if (data.type === 'day' && data.requestId === request.current) { setResult(data); setBusy(false); }
      if (data.type === 'error' && (data.requestId === undefined || data.requestId === request.current || data.requestId === `episode-${episodeRequest.current}`)) {
        setError(data.message); setEpisodeLoading(false); setBusy(false); setProgress(null);
      }
    };
    next.onerror = () => { setError('Procesarea s-a întrerupt. Selectează din nou fișierele datasetului.'); setBusy(false); setProgress(null); };
    next.postMessage({ type: 'index', files });
  }
  function exportDay(events = false) {
    const name = `replace-bg-${participant.replace(/[^a-z0-9_-]/gi, '_')}-day-${day}${events ? '-events' : ''}.csv`;
    saveTextFile(name, events ? treatmentCsv(treatments) : trainingCsv(entries), 'text/csv')
      .catch(reason => { if (!/cancel/i.test(reason?.message || '')) setError(`Exportul nu a putut fi salvat: ${reason.message}`); });
  }
  return <main className="training-lab">
    <header className="lab-heading"><div><a className="lab-back" href="./">TeD · Aplicația principală</a><h1>Laborator de date</h1><p>Explorează REPLACE-BG și pregătește datele pentru antrenare.</p></div><span className="lab-badge">Spațiu de cercetare</span></header>
    <section className="lab-import" aria-label="Import dataset">
      <div><h2>Încarcă glicemia, mesele și insulina</h2><p>Selectează împreună <strong>HDeviceCGM.txt</strong>, <strong>HDeviceWizard.txt</strong>, <strong>HDeviceBolus.txt</strong> și <strong>HDeviceBasal.txt</strong> din <strong>Data Tables</strong>. Poți adăuga tabele și ulterior; reimportul înlocuiește doar tabelul respectiv. Procesarea are loc în browser, separat de datele CareLink.</p><p className="lab-muted">Fișierul rămâne deschis doar în această sesiune. Reîncărcarea paginii golește importul din memorie; adnotările salvate rămân în baza locală.</p></div>
      <div className="lab-actions"><label className="primary-button lab-file">Selectează fișierele<input ref={fileInput} type="file" multiple disabled={progress !== null || annotationDirty} accept=".txt,.csv" onChange={importFile} /></label>{filename && <button className="secondary-button" disabled={annotationDirty} onClick={clear}>{progress !== null ? 'Anulează' : 'Golește laboratorul'}</button>}</div>
    </section>
    <p><a className="lab-back" href="./classifier.html" aria-disabled={annotationDirty} onClick={event => { if (annotationDirty) event.preventDefault(); }}>Analizează clasificatorul și erorile →</a></p>
    <aside className="lab-storage">
      <p><strong>Unde se salvează:</strong> adnotările, observațiile episodului și istoricul reviziilor sunt păstrate în <code>frontend/.private/annotations/episodes.sqlite</code>, pe calculatorul pe care rulează serverul TeD. Exporturile CSV/JSONL se descarcă prin browser.</p>
      <button className="secondary-button" disabled={annotationDirty || episodeLoading} onClick={() => { setShowArchive(value => !value); setSelectedEpisode(null); }}>{showArchive ? 'Ascunde arhiva' : 'Adnotări salvate și exporturi'}</button>
      {showArchive && <EpisodeAnnotation key="replace-bg-archive" entries={EMPTY} eventId={null} sourceFormat="replace-bg" fixedIdentity={{ patient_id: 'replace-bg', source_dataset_id: 'replace-bg' }} onDirtyChange={setAnnotationDirty} />}
    </aside>
    {error && <p className="error" role="alert">{error}</p>}
    {progress !== null && <div className="lab-progress" role="status"><label htmlFor="lab-progress">Se indexează {filename} — {Math.round(progress * 100)}%</label><progress id="lab-progress" max="1" value={progress} /><p>Fișierele mari pot necesita câteva minute. Poți continua să folosești aplicația principală.</p></div>}
    {!dataset && progress === null && !error && <div className="lab-empty"><h2>Un participant. O zi. Valorile originale.</h2><p>După import poți alege participantul și ziua studiului, inspecta graficul și descărca valorile zilei în CSV.</p><p>Zilele sunt relative la înscrierea în studiu; ziua −1 precede înscrierea. Nu sunt date calendaristice.</p></div>}
    {dataset && <>
      <p className="lab-file-info">{dataset.sources.map(source => source.name).join(', ')} · {dataset.participants.length} participanți · {dataset.accepted.toLocaleString('ro-RO')} rânduri acceptate · {dataset.skipped.toLocaleString('ro-RO')} rânduri excluse · {dataset.missing.toLocaleString('ro-RO')} valori lipsă</p>
      <ul className="lab-source-status">{[['cgm', 'Glicemie'], ['meal', 'Carbohidrați'], ['bolus', 'Bolusuri'], ['basal', 'Bazală']].map(([kind, label]) => {
        const source = dataset.sources.find(item => item.kind === kind);
        return <li key={kind}><strong>{label}</strong>: {source ? `${source.accepted.toLocaleString('ro-RO')} rânduri acceptate; ${source.skipped.toLocaleString('ro-RO')} excluse` : 'tabel neîncărcat'}</li>;
      })}</ul>
      <section className="lab-controls" aria-label="Selectare serie">
        <div className="lab-field"><label htmlFor="lab-participant">Participant</label><select id="lab-participant" disabled={progress !== null || annotationDirty} value={participant} onChange={event => { const selected = selectGlucoseDay(dataset.participants, event.target.value); setParticipant(selected.participant); setDay(selected.day); }}>{dataset.participants.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}</select></div>
        <div className="lab-field"><label htmlFor="lab-day">Zi față de înscriere</label><select id="lab-day" disabled={progress !== null || annotationDirty} value={day} onChange={event => setDay(event.target.value)}>{days.map(item => <option key={item.day} value={item.day}>Ziua {item.day} · {item.glucoseCount} glicemii · {item.treatmentCount} evenimente</option>)}</select></div>
        <button className="secondary-button" disabled={!entries.length || busy} onClick={() => exportDay()}>Exportă glicemia CSV</button>
        <button className="secondary-button" disabled={!treatments.length || busy} onClick={() => exportDay(true)}>Exportă evenimentele CSV</button>
      </section>
      {annotationDirty && <p role="status">Salvează sau abandonează modificările adnotării înainte să schimbi participantul, ziua sau fișierele.</p>}
      {participant && <ParticipantAnnotationCount key={participant} participant={participant} editing={annotationDirty} />}
      <p className="lab-muted">Timpul urmează ceasul dispozitivului (DeviceTm). Zilele negative sunt păstrate; intervalele fără măsurători nu sunt completate artificial.</p>
      {busy && <p role="status">Se citesc măsurătorile zilei…</p>}
      {result && <>
        {!summary && <div className="lab-glucose-empty" role="status">
          <p>{!dataset.sources.some(source => source.kind === 'cgm')
            ? 'Glicemia nu este încărcată. Adaugă HDeviceCGM.txt; mesele și insulina deja importate se păstrează.'
            : `Nu există valori de glicemie pentru participantul ${participant}, ziua ${day}. Evenimentele acestei zile sunt afișate în continuare.`}</p>
          {!dataset.sources.some(source => source.kind === 'cgm')
            ? <button className="secondary-button" onClick={() => fileInput.current.click()}>Adaugă fișierul CGM</button>
            : days.some(item => item.glucoseCount > 0)
              ? <button className="secondary-button" disabled={annotationDirty} onClick={() => setDay(String(days.find(item => item.glucoseCount > 0).day))}>Arată o zi cu glicemie</button>
              : <p>Acest participant nu are valori CGM în fișierul încărcat. Alege un alt participant.</p>}
        </div>}
        <section className="detail-panel lab-chart"><div className="panel-heading"><h2>Participant {participant} · Ziua {day}</h2><span>{summary ? `Medie ${summary.mean} mg/dL · ${summary.count} valori` : 'Fără valori de glicemie'}</span></div><Chart key={`${participant}:${day}`} entries={entries} ceiling={ceiling} treatments={chartTreatments} intervals={episodeIntervals} /></section>
        <p className="lab-muted">Mesele sunt marcate jos pe grafic, bolusurile sus, iar bazala pe rândul de sub bolusuri. Apasă un simbol pentru oră și valoare.</p>
        <p className="lab-muted">{result.duplicates} duplicate identice eliminate din ziua afișată și export. {result.conflicts} valori diferite la aceeași oră păstrate pentru verificare. Exportul păstrează ID-ul participantului, ziua relativă și valorile lipsă.</p>
        <section className="detail-panel lab-episodes" aria-label="Episoade Replace-BG">
          <div className="panel-heading"><h2>Episoade de adnotat</h2><span>{result.episodes?.length || 0} episoade confirmate</span></div>
          <p className="lab-event-note">Alege un episod de hipo/hiperglicemie pentru a scrie explicația și a revizui etichetele. Sunt incluse episoadele care traversează ziua selectată.</p>
          {!result.episodes?.length && <p className="lab-event-note">Nu au fost detectate episoade susținute de cel puțin 15 minute pentru această zi.</p>}
          <div className="lab-episode-list">{result.episodes?.map(event => <button key={event.event_id} className="secondary-button lab-episode-button" disabled={annotationDirty || episodeLoading} aria-pressed={selectedEpisode?.eventId === event.event_id} onClick={() => chooseEpisode(event.event_id)}>
            <strong>{event.type === 'HYPO' ? 'Hipoglicemie' : 'Hiperglicemie'} · Nivel {event.level}</strong>
            <span>{studyLabel(event.start_at)} – {studyLabel(event.end_at)}</span>
            <span>{event.duration_minutes} min · {event.min_glucose}–{event.max_glucose} mg/dL</span>
            <span>Editează adnotarea</span>
          </button>)}</div>
          {episodeLoading && <p className="lab-event-note" role="status">Se pregătește contextul episodului, inclusiv zilele vecine…</p>}
          {selectedEpisode && <div className="lab-annotation-editor"><EpisodeAnnotation
            key={`${participant}:${selectedEpisode.eventId}`} entries={EMPTY} eventId={selectedEpisode.eventId}
            autoOpen sourceFormat="replace-bg" participantId={participant} sourceRows={selectedEpisode.rows}
            fixedIdentity={{ patient_id: `replace-bg-${participant}`, source_dataset_id: 'replace-bg' }} onDirtyChange={setAnnotationDirty} />
          </div>}
        </section>
      </>}
      <nav className="lab-day-navigation" aria-label="Navigare între zilele de studiu">
        <button className="secondary-button" disabled={dayNavigationDisabled || dayIndex <= 0}
          onClick={() => moveDay(-1)}>← Ziua precedentă</button>
        <span className="lab-day-position" aria-live="polite">Participant {participant} · <strong>Ziua {day}</strong></span>
        <button className="secondary-button" disabled={dayNavigationDisabled || dayIndex < 0 || dayIndex >= days.length - 1}
          onClick={() => moveDay(1)}>Ziua următoare →</button>
        {annotationDirty && <small>Salvează sau abandonează modificările înainte să schimbi ziua.</small>}
      </nav>
    </>}
  </main>;
}

function treatmentValue(row) {
  if (row.kind === 'meal') return `${row.carbs} (CarbInput brut)`;
  if (row.kind === 'bolus') return row.units === null ? 'Cantitate necunoscută' : `${Number(row.units.toFixed(4))} U (componente înregistrate)`;
  return `${row.rate === null ? 'Rată necunoscută' : `${row.rate} U/oră`}${row.durationMs === null ? ' · durată necunoscută' : ` · ${Number((row.durationMs / 60000).toFixed(2))} min`}`;
}
