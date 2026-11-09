import React, { useEffect, useId, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { ANNOTATION_TAXONOMY, SOURCES, CERTAINTIES, CAUSAL_STATUSES, newAnnotation, validateAnnotations, validateFacts } from './annotation-schema.js';
import './annotations.css';
import { studyLabel } from './replace-bg-episodes.js';
const identityKey = 'ted-annotation-identity-v1';
const readIdentity = () => { try { return JSON.parse(localStorage.getItem(identityKey)) || {}; } catch { return {}; } };
const sourceNames = { USER_REPORTED: 'Raportat de utilizator', MACHINE_INFERRED: 'Interpretare propusă', DETERMINISTIC_RULES: 'Observat prin reguli' };
export default function EpisodeAnnotation({ entries, eventId, sourceFormat, participantId, sourceRows, fixedIdentity, onDirtyChange, autoOpen = false }) {
  const approvalHelpId = useId();
  const [identity, setIdentity] = useState(() => fixedIdentity || readIdentity());
  const [document, setDocument] = useState(null), [related, setRelated] = useState([]);
  const [text, setText] = useState(''), [language, setLanguage] = useState('ro');
  const [annotations, setAnnotations] = useState([]), [facts, setFacts] = useState([]);
  const [label, setLabel] = useState('UNKNOWN_CONTEXT');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [history, setHistory] = useState(null), [archive, setArchive] = useState(null), [exports, setExports] = useState(null);
  const [acknowledge, setAcknowledge] = useState(false), [dirty, setDirty] = useState(false), [deletePending, setDeletePending] = useState(false);
  const [archived, setArchived] = useState(false);
  const [storagePath, setStoragePath] = useState('frontend/.private/annotations/episodes.sqlite');
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const timeLabel = at => document?.context.time_axis?.kind === 'STUDY_RELATIVE' ? studyLabel(at) : at;
  useEffect(() => {
    setDocument(null); setMessage(''); setHistory(null); setArchive(null); setExports(null); setDirty(false); setDeletePending(false);
  }, [eventId, entries]);
  useEffect(() => { if (autoOpen && eventId) open(); }, [eventId, autoOpen]);
  function apply(response) {
    const d = response.document;
    if (response.storage?.database_path) setStoragePath(response.storage.database_path);
    setDocument(d); setRelated(response.related || []); setText(d.user_explanation.text); setLanguage(d.user_explanation.language);
    setAnnotations(d.annotations); setFacts(d.reported_facts); setAcknowledge(false); setDirty(false); setHistory(null); setDeletePending(false);
  }
  async function operation(fn) {
    setBusy(true); setMessage('');
    try { await carelinkRequest('/api/carelink/status'); await fn(); }
    catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  function open() {
    operation(async () => {
      const replaceBg = sourceFormat === 'replace-bg';
      if (replaceBg && (!participantId || !Array.isArray(sourceRows) || !sourceRows.length)) {
        throw new Error('Contextul Replace-BG nu este încă disponibil. Selectează din nou episodul din listă.');
      }
      let response;
      try {
        response = await carelinkRequest(replaceBg ? '/api/annotations/open-replace-bg' : '/api/annotations/open', replaceBg
          ? { source_format: 'replace-bg', participant_id: participantId, rows: sourceRows, event_id: eventId }
          : { source_format: 'carelink', entries, event_id: eventId, patient_id: identity.patient_id, source_dataset_id: identity.source_dataset_id });
      } catch (error) {
        if (replaceBg && ['Rută inexistentă.', 'Observații de episod invalide.'].includes(error.message)) {
          throw new Error('Serverul local rulează o versiune veche, fără ruta de adnotare Replace-BG. Oprește npm run dev cu Ctrl+C și pornește-l din nou din folderul frontend, apoi apasă din nou Deschide adnotarea episodului. Importul din această pagină poate rămâne deschis.');
        }
        throw error;
      }
      apply(response); setArchived(false);
      if (!fixedIdentity) { try { localStorage.setItem(identityKey, JSON.stringify(identity)); } catch {} }
      setMessage('Snapshotul episodului este deschis. Explicațiile și revizuirile se salvează local.');
    });
  }
  async function save(status = 'draft') {
    const response = await carelinkRequest('/api/annotations/save', { episode_id: document.episode_id, revision: document.revision,
      explanation: text, language, annotations, reported_facts: facts, status, acknowledge_changed_context: acknowledge, ...(status === 'reviewed' ? { reviewed_explanation_text: text } : {}) });
    apply(response); return response.document;
  }
  function changeAnnotation(index, patch) {
    setAnnotations(rows => rows.map((row, i) => i === index ? { ...row, ...patch, reviewed: false, certainty: patch.certainty || (row.certainty === 'USER_CONFIRMED' ? 'UNCERTAIN' : row.certainty) } : row));
    setDirty(true);
  }
  function download(file) {
    const url = URL.createObjectURL(new Blob([file.content], { type: `${file.type};charset=utf-8` }));
    const link = window.document.createElement('a'); link.href = url; link.download = file.name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const explanationChanged = document && text !== document.user_explanation.text;
  const approvalIssues = [];
  if (document) {
    if (!annotations.length) approvalIssues.push('Adaugă cel puțin o etichetă sau alege „Necunoscut / Nu pot determina”.');
    const pendingLabels = annotations.filter(row => !row.reviewed).length;
    const pendingFacts = facts.filter(row => !row.reviewed).length;
    if (pendingLabels) approvalIssues.push(`Bifează „Am revizuit această etichetă” pentru ${pendingLabels} etichete nerevizuite.`);
    if (pendingFacts) approvalIssues.push(`Bifează „Am verificat relatarea” pentru ${pendingFacts} fapte nerevizuite.`);
    if (document.linkage_status === 'needs_review' && !acknowledge) approvalIssues.push('Confirmă reverificarea contextului modificat la începutul editorului.');
    if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)) approvalIssues.push('Completează limba explicației cu un cod valid, de exemplu ro sau en.');
    try { validateAnnotations(annotations, document.context); validateFacts(facts, text); }
    catch (error) { approvalIssues.push(error.message); }
  }
  const canApprove = Boolean(document) && approvalIssues.length === 0;
  return <section className="episode-annotation" aria-label="Adnotarea episodului">
    <h3>Explicația și adnotarea episodului</h3>
    <p className="carelink-help">Salvare persistentă pe acest calculator: <code>{storagePath}</code>. Fișierele exportate ajung în folderul de descărcări ales de browser.</p>
    {!eventId && <p>Selectează un episod din listă pentru o adnotare nouă sau deschide un episod deja salvat din arhivă.</p>}
    <p className="carelink-help">Păstrează observațiile, relatarea ta și ipotezele separat. Asocierea cu un episod nu confirmă o cauză medicală. Salvarea manuală funcționează fără AI.</p>
    <fieldset disabled={busy} className="annotation-identity"><legend>Identitate pentru dataset</legend>
      <label>Pacient pseudonim<input value={identity.patient_id || ''} disabled={dirty || Boolean(fixedIdentity)} maxLength={80} placeholder="participant_001" onChange={e => setIdentity({ ...identity, patient_id: e.target.value })} /></label>
      <label>Sursă / colecție<input value={identity.source_dataset_id || ''} disabled={dirty || Boolean(fixedIdentity)} maxLength={80} placeholder="carelink_personal" onChange={e => setIdentity({ ...identity, source_dataset_id: e.target.value })} /></label>
      <p className="carelink-help">Folosește același pseudonim pentru aceeași persoană în toate importurile; persoane diferite trebuie să aibă pseudonime diferite. Păstrează numele colecției la reimport.</p>
      <button className="secondary-button" disabled={dirty || !eventId || !identity.patient_id || !identity.source_dataset_id} onClick={open}>{document ? 'Redeschide episodul curent' : 'Deschide adnotarea episodului'}</button>
    </fieldset>
    <div className="annotation-actions">
      <button className="secondary-button" disabled={busy || dirty} onClick={() => operation(async () => setArchive((await carelinkRequest('/api/annotations/list', sourceFormat === 'replace-bg' ? { source_dataset_id: 'replace-bg' } : {})).episodes))}>Episoade salvate</button>
      <button className="secondary-button" disabled={busy || dirty} onClick={() => operation(async () => setExports((await carelinkRequest('/api/annotations/export', sourceFormat === 'replace-bg' ? { source_dataset_id: 'replace-bg' } : {})).files))}>Pregătește exportul pentru antrenare</button>
    </div>
    {archive && <details open><summary>Arhivă locală · {archive.length} episoade</summary><ul>{archive.map(row => <li key={row.episode_id}><button className="text-button" disabled={busy || dirty} onClick={() => operation(async () => { apply(await carelinkRequest('/api/annotations/get', { episode_id: row.episode_id })); setArchived(true); })}>{row.patient_id} · {row.time_axis === 'STUDY_RELATIVE' ? studyLabel(row.start_at) : row.start_at} · {row.status}{row.linkage_status === 'needs_review' ? ' · context de reverificat' : ''}</button></li>)}</ul></details>}
    {exports && <div className="annotation-export"><strong>Export local cu date medicale sensibile</strong><p>Etichetele aprobate sunt în annotations.csv; sugestiile și etichetele nerevizuite sunt separate în weak_labels.csv. Separă viitoarele seturi pe pacient.</p><div className="annotation-actions">{exports.map(file => <button className="secondary-button" key={file.name} onClick={() => download(file)}>{file.name}</button>)}</div></div>}
    {document && <fieldset disabled={busy} className="annotation-editor"><legend>{archived ? 'Snapshot din arhivă' : 'Adnotarea selectată'}</legend>
      <p>{document.patient_id} · {document.source_dataset_id} · {timeLabel(document.context.event.start_at)} – {timeLabel(document.context.event.end_at)}<br />Revizia {document.revision} · {document.annotation_status === 'reviewed' ? 'Episod revizuit' : 'Ciornă'}{dirty ? ' · modificări nesalvate' : ''}</p>
      {archived && <p className="carelink-help">Editezi snapshotul arhivat de mai sus, care poate diferi de episodul deschis în grafic.</p>}
      {document.linkage_status === 'needs_review' && <div className="annotation-notice"><strong>Observații sau limite schimbate la reimport</strong><p>Adnotările nu au fost transferate. Verifică snapshotul înainte de a-l aproba din nou. Exportul exclude etichetele sale din setul de referință până la reverificare.</p><label><input type="checkbox" checked={acknowledge} onChange={e => setAcknowledge(e.target.checked)} />Am reverificat acest snapshot și legătura lui cu episodul.</label></div>}
      {related.length > 0 && <details><summary>Snapshoturi suprapuse ({related.length})</summary><ul>{related.map(row => <li key={row.episode_id}>{timeLabel(row.start_at)} – {timeLabel(row.end_at)} · {row.episode_type} <button className="text-button" disabled={dirty} onClick={() => operation(async () => { apply(await carelinkRequest('/api/annotations/get', { episode_id: row.episode_id })); setArchived(true); })}>Deschide snapshotul</button></li>)}</ul></details>}
      <details><summary>Observații originale și date lipsă</summary><p>{document.missing_information.join(', ')}</p><ul>{document.observed_patterns.map(row => <li key={row.label}>{row.label} · {sourceNames[row.source]} · fără atribuire cauzală</li>)}</ul><div className="annotation-observations"><ul>{document.context.observations.map(row => <li key={row.id}>{row.statement}<br /><small>{row.id}</small></li>)}</ul></div></details>
      <label className="annotation-text">What happened during this episode?<textarea rows={5} maxLength={12000} placeholder="Descrie masa, momentul bolusului și alte circumstanțe cunoscute…" value={text} onChange={e => {
        setText(e.target.value); setFacts(rows => rows.map(row => ({ ...row, reviewed: false }))); setAnnotations(rows => rows.map(row => ({ ...row, reviewed: false, certainty: row.certainty === 'USER_CONFIRMED' ? 'UNCERTAIN' : row.certainty }))); setDirty(true);
      }} /></label>
      <label>Limba explicației<input value={language} maxLength={20} onChange={e => { setLanguage(e.target.value); setDirty(true); }} /></label>
      <div className="annotation-actions"><button className="secondary-button" onClick={() => operation(async () => { await save(); setMessage('Explicația și ciorna au fost salvate.'); })}>Salvează explicația / ciorna</button>
      <button className="secondary-button" disabled={!text.trim()} onClick={() => operation(async () => {
        const saved = dirty ? await save() : document;
        apply(await carelinkRequest('/api/annotations/suggest', { episode_id: saved.episode_id, revision: saved.revision }, undefined, 75000));
        setMessage('Sugestiile sunt salvate separat. Adaugă în editor doar ce dorești să revizuiești.');
      })}>Generează sugestii locale</button></div>
      <p className="carelink-help">Sugestiile folosesc doar Ollama local și pornesc la apăsarea butonului. Modelul nu poate confirma relatarea sau aproba etichetele.</p>
      {document.suggestions.length > 0 && <details><summary>Sugestii AI păstrate separat ({document.suggestions.length})</summary>{document.suggestions.map(batch => <div className="annotation-suggestion" key={batch.suggestion_id}><p>{batch.model_id} · {batch.prompt_version} · {batch.generated_at}</p><ul>{batch.annotations.map((row, i) => <li key={i}>{row.label}: {row.description} · nerevizuit</li>)}</ul><button className="secondary-button" disabled={batch.explanation_text !== text} onClick={() => {
        setAnnotations(rows => [...rows, ...batch.annotations.filter(row => !rows.some(existing => existing.label === row.label)).map(row => ({ ...row, reviewed: false }))]);
        setFacts(rows => [...rows, ...batch.reported_facts.filter(row => !rows.some(existing => existing.quote === row.quote && existing.text === row.text)).map(row => ({ ...row, reviewed: false }))]); setDirty(true);
      }}>Adaugă sugestiile în editor pentru revizuire</button>{batch.explanation_text !== text && <p>Explicația a fost schimbată; generează sugestii pentru versiunea curentă.</p>}</div>)}</details>}
      <h4>Fapte raportate, separate de ipoteze</h4>
      {facts.length === 0 && <p className="carelink-help">Relatarea originală este păstrată mai sus. Poți extrage manual fapte și citate, fără a le considera observații CGM.</p>}
      {facts.map((fact, index) => <div className="annotation-item" key={index}><label>Fapt raportat<textarea value={fact.text} maxLength={2000} onChange={e => { setFacts(rows => rows.map((row, i) => i === index ? { ...row, text: e.target.value, reviewed: false } : row)); setDirty(true); }} /></label><label>Citat exact din explicație<textarea value={fact.quote} maxLength={2000} onChange={e => { setFacts(rows => rows.map((row, i) => i === index ? { ...row, quote: e.target.value, reviewed: false } : row)); setDirty(true); }} /></label><label><input type="checkbox" checked={fact.reviewed} onChange={e => { setFacts(rows => rows.map((row, i) => i === index ? { ...row, reviewed: e.target.checked } : row)); setDirty(true); }} />Am verificat relatarea, fără a confirma cauzalitatea</label><button className="text-button" onClick={() => { setFacts(rows => rows.filter((_, i) => i !== index)); setDirty(true); }}>Elimină faptul</button></div>)}
      <button className="secondary-button" onClick={() => { setFacts(rows => [...rows, { text: '', quote: '', source: 'USER_REPORTED', reviewed: false }]); setDirty(true); }}>Adaugă un fapt raportat</button>
      <h4>Etichete și ipoteze</h4>
      <div className="annotation-actions"><label>Etichetă nouă<select value={label} onChange={e => setLabel(e.target.value)}>{ANNOTATION_TAXONOMY.map(row => <option key={row.label}>{row.label}</option>)}</select></label><button className="secondary-button" disabled={annotations.some(row => row.label === label)} onClick={() => { setAnnotations(rows => [...rows, newAnnotation(label)]); setDirty(true); }}>Adaugă eticheta</button><button className="secondary-button" disabled={annotations.some(row => row.label === 'UNKNOWN_CONTEXT')} onClick={() => { setAnnotations(rows => [...rows, newAnnotation('UNKNOWN_CONTEXT')]); setDirty(true); }}>Necunoscut / Nu pot determina</button></div>
      {annotations.map((row, index) => <div className="annotation-item" key={index}>
        <label>Etichetă<select value={row.label} onChange={e => changeAnnotation(index, { label: e.target.value, category: ANNOTATION_TAXONOMY.find(item => item.label === e.target.value).category })}>{ANNOTATION_TAXONOMY.map(item => <option key={item.label}>{item.label}</option>)}</select></label>
        <p className="carelink-help">{row.category} · {row.reviewed ? 'Revizuită de utilizator' : 'Nerevizuită'}</p>
        <label>Proveniență<select value={row.source} onChange={e => changeAnnotation(index, { source: e.target.value })}>{SOURCES.map(value => <option key={value} value={value}>{sourceNames[value]}</option>)}</select></label>
        <label>Certitudine<select value={row.certainty} onChange={e => changeAnnotation(index, { certainty: e.target.value })}>{CERTAINTIES.filter(value => value !== 'USER_CONFIRMED').map(value => <option key={value}>{value}</option>)}{row.certainty === 'USER_CONFIRMED' && <option>USER_CONFIRMED</option>}</select></label>
        <label>Statut cauzal<select value={row.causal_status} onChange={e => changeAnnotation(index, { causal_status: e.target.value })}>{CAUSAL_STATUSES.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Descriere<textarea maxLength={2000} value={row.description} onChange={e => changeAnnotation(index, { description: e.target.value })} /></label>
        <details><summary>Dovezi înregistrate ({row.evidence_references.length})</summary><div className="annotation-observations">{document.context.observations.map(observation => <label key={observation.id}><input type="checkbox" checked={row.evidence_references.includes(observation.id)} onChange={e => changeAnnotation(index, { evidence_references: e.target.checked ? [...row.evidence_references, observation.id] : row.evidence_references.filter(id => id !== observation.id) })} />{observation.statement}</label>)}</div></details>
        <label><input type="checkbox" checked={row.reviewed} onChange={e => { setAnnotations(rows => rows.map((item, i) => i === index ? { ...item, reviewed: e.target.checked, certainty: (e.target.checked && item.certainty === 'UNREVIEWED') || (!e.target.checked && item.certainty === 'USER_CONFIRMED') ? 'UNCERTAIN' : item.certainty } : item)); setDirty(true); }} />Am revizuit această etichetă; nu confirmă o cauză medicală</label>
        {row.source === 'USER_REPORTED' && row.reviewed && <label><input type="checkbox" checked={row.certainty === 'USER_CONFIRMED'} onChange={e => { setAnnotations(rows => rows.map((item, i) => i === index ? { ...item, certainty: e.target.checked ? 'USER_CONFIRMED' : 'UNCERTAIN' } : item)); setDirty(true); }} />Confirm informația raportată</label>}
        <button className="text-button" onClick={() => { setAnnotations(rows => rows.filter((_, i) => i !== index)); setDirty(true); }}>Elimină eticheta</button>
      </div>)}
      <div id={approvalHelpId} className="annotation-approval-help" aria-live="polite">
        {approvalIssues.length > 0 ? <><strong>Pentru a aproba episodul:</strong><ul>{approvalIssues.map(issue => <li key={issue}>{issue}</li>)}</ul></> : <p>Toate etichetele și faptele sunt revizuite. Butonul salvează și explicația curentă.</p>}
      </div>
      <div className="annotation-actions"><button className="primary-button" aria-describedby={approvalHelpId} disabled={!canApprove || busy} onClick={() => operation(async () => { await save('reviewed'); setMessage('Adnotările au fost aprobate și salvate.'); })}>Aprobă și salvează episodul</button><button className="secondary-button" onClick={() => operation(async () => { await save(); setMessage('Ciornă salvată.'); })}>Salvează ciorna</button><button className="secondary-button" disabled={dirty} onClick={() => operation(async () => setHistory((await carelinkRequest('/api/annotations/history', { episode_id: document.episode_id })).revisions))}>Istoric revizii</button></div>
      {explanationChanged && <p>Explicația modificată va fi salvată odată cu aprobarea. Revizuiește etichetele și faptele pentru această versiune a textului.</p>}
      <p role="status">{busy ? 'Se procesează local…' : message}</p>
      {dirty && <button className="text-button" onClick={() => operation(async () => { apply(await carelinkRequest('/api/annotations/get', { episode_id: document.episode_id })); setMessage('Modificările nesalvate au fost abandonate.'); })}>Renunță la modificările nesalvate și reîncarcă</button>}
      {history && <details open><summary>Istoric · {history.length} revizii</summary>{history.map(row => <details key={row.revision}><summary>Revizia {row.revision} · {row.saved_at}</summary><pre className="annotation-json">{JSON.stringify(row.document, null, 2)}</pre></details>)}</details>}
      <button className="text-button" onClick={() => setDeletePending(true)}>Șterge adnotarea și istoricul</button>
      {deletePending && <div className="annotation-notice"><p>Ștergerea elimină acest snapshot și toate reviziile lui din baza locală. Exporturile deja descărcate se șterg separat.</p><button className="secondary-button" onClick={() => operation(async () => { await carelinkRequest('/api/annotations/delete', { episode_id: document.episode_id }); setDocument(null); setDirty(false); setArchive(null); setExports(null); setHistory(null); setDeletePending(false); setMessage('Adnotarea și istoricul au fost șterse.'); })}>Confirmă ștergerea</button><button className="text-button" onClick={() => setDeletePending(false)}>Anulează</button></div>}
    </fieldset>}
    {!document && <p role="status">{busy ? 'Se procesează local…' : message}</p>}
  </section>;
}
