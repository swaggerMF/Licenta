import { ANNOTATION_REQUEST_TIMEOUT_MS } from './ai-timeouts.js';
import React, { useEffect, useId, useState } from 'react';
import { carelinkRequest } from './carelink-api.js';
import { saveTextFile } from './save-file.js';
import { ANNOTATION_TAXONOMY, SOURCES, CERTAINTIES, CAUSAL_STATUSES, newAnnotation, validateAnnotations, validateFacts } from './annotation-schema.js';
import './annotations.css';
import { studyLabel } from './replace-bg-episodes.js';
import { labelNames } from './annotation-labels.js';
import AnnotationProposal from './AnnotationProposal.jsx';
import AnnotationQueue from './AnnotationQueue.jsx';
import ModelSuggestions from './ModelSuggestions.jsx';
import EpisodeExplanation from './EpisodeExplanation.jsx';
const certaintyNames = { UNREVIEWED: 'Încă nerevizuită', USER_CONFIRMED: 'Informație confirmată de utilizator', UNCERTAIN: 'Nesigură', UNKNOWN: 'Nu știu' };
const causalNames = { NOT_ASSERTED: 'Nu afirm o cauză', POSSIBLE_CONTRIBUTOR: 'Posibil factor', UNKNOWN: 'Nu pot determina' };
const identityKey = 'ted-annotation-identity-v1';
const readIdentity = () => { try { return JSON.parse(localStorage.getItem(identityKey)) || {}; } catch { return {}; } };
const sourceNames = { USER_REPORTED: 'Raportat de utilizator', MACHINE_INFERRED: 'Interpretare propusă', DETERMINISTIC_RULES: 'Observat prin reguli' };
export default function EpisodeAnnotation({ entries, eventId, sourceFormat, participantId, sourceRows, fixedIdentity, onDirtyChange, savedEpisodeId, onSaved, autoOpen = false }) {
  const approvalHelpId = useId();
  const simpleLabelsId = useId();
  const simpleExplanationId = useId();
  const [advanced, setAdvanced] = useState(false);
  const [identity, setIdentity] = useState(() => fixedIdentity || readIdentity());
  const [document, setDocument] = useState(null), [related, setRelated] = useState([]);
  const [text, setText] = useState(''), [language, setLanguage] = useState('ro');
  const [annotations, setAnnotations] = useState([]), [facts, setFacts] = useState([]);
  const [label, setLabel] = useState('UNKNOWN_CONTEXT');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [history, setHistory] = useState(null), [archive, setArchive] = useState(null), [exports, setExports] = useState(null);
  const [acknowledge, setAcknowledge] = useState(false), [dirty, setDirty] = useState(false), [deletePending, setDeletePending] = useState(false);
  const [proposalDirty, setProposalDirty] = useState(false);
  const [archived, setArchived] = useState(false);
  const [storagePath, setStoragePath] = useState('frontend/.private/annotations/episodes.sqlite');
  useEffect(() => { onDirtyChange?.(dirty || proposalDirty || busy); return () => onDirtyChange?.(false); }, [dirty, proposalDirty, busy, onDirtyChange]);
  const timeLabel = at => document?.context.time_axis?.kind === 'STUDY_RELATIVE' ? studyLabel(at) : at;
  useEffect(() => {
    setDocument(null); setMessage(''); setHistory(null); setArchive(null); setExports(null); setDirty(false); setDeletePending(false);
  }, [eventId, entries]);
  useEffect(() => { if (autoOpen && eventId) open(); }, [eventId, autoOpen]);
  useEffect(() => {
    if (savedEpisodeId) operation(async () => {
      apply(await carelinkRequest('/api/annotations/get', { episode_id: savedEpisodeId })); setArchived(true);
    });
  }, [savedEpisodeId]);
  function apply(response) {
    const d = response.document;
    if (response.storage?.database_path) setStoragePath(response.storage.database_path);
    setDocument(d); setRelated(response.related || []); setText(d.user_explanation.text); setLanguage(d.user_explanation.language);
    onSaved?.(d);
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
      setMessage('');
    });
  }
  async function save(status = 'draft', candidateAnnotations = annotations) {
    const response = await carelinkRequest('/api/annotations/save', { episode_id: document.episode_id, revision: document.revision,
      explanation: text, language, annotations: candidateAnnotations, reported_facts: facts, status, acknowledge_changed_context: acknowledge, ...(status === 'reviewed' ? { reviewed_explanation_text: text } : {}) });
    apply(response); return response.document;
  }
  function changeAnnotation(index, patch) {
    setAnnotations(rows => rows.map((row, i) => i === index ? { ...row, ...patch, reviewed: false, certainty: patch.certainty || (row.certainty === 'USER_CONFIRMED' ? 'UNCERTAIN' : row.certainty) } : row));
    setDirty(true);
  }
  function download(file) {
    saveTextFile(file.name, file.content, file.type).catch(error => { if (!/cancel/i.test(error?.message || '')) setMessage(`Exportul nu a putut fi salvat: ${error.message}`); });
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
  const archiveTools = (<details className="annotation-tools"><summary>Arhivă, export și stocare</summary><p className="carelink-help">Salvare persistentă pe acest calculator: <code>{storagePath}</code>. Fișierele exportate ajung în folderul de descărcări ales de browser.</p>
    <div className="annotation-actions">
      <button className="secondary-button" disabled={busy || dirty || proposalDirty} onClick={() => operation(async () => setArchive((await carelinkRequest('/api/annotations/list', sourceFormat === 'replace-bg' ? { source_dataset_id: 'replace-bg' } : {})).episodes))}>Episoade salvate</button>
      <button className="secondary-button" disabled={busy || dirty || proposalDirty} onClick={() => operation(async () => setExports((await carelinkRequest('/api/annotations/export', sourceFormat === 'replace-bg' ? { source_dataset_id: 'replace-bg' } : {})).files))}>Pregătește exportul pentru antrenare</button>
    </div>
    {archive && <details open><summary>Arhivă locală · {archive.length} episoade</summary><ul>{archive.map(row => <li key={row.episode_id}><button className="text-button" disabled={busy || dirty || proposalDirty} onClick={() => operation(async () => { apply(await carelinkRequest('/api/annotations/get', { episode_id: row.episode_id })); setArchived(true); })}>{row.patient_id} · {row.time_axis === 'STUDY_RELATIVE' ? studyLabel(row.start_at) : row.start_at} · {row.status}{row.linkage_status === 'needs_review' ? ' · context de reverificat' : ''}</button></li>)}</ul></details>}
    {exports && <div className="annotation-export"><strong>Export local cu date medicale sensibile</strong><p>Etichetele aprobate sunt în annotations.csv; sugestiile și etichetele nerevizuite sunt separate în weak_labels.csv. Separă viitoarele seturi pe pacient.</p><div className="annotation-actions">{exports.map(file => <button className="secondary-button" key={file.name} onClick={() => download(file)}>{file.name}</button>)}</div></div>}
    </details>);
  const identitySetup = (<details className="annotation-setup" open={document ? undefined : true}><summary>Persoana și colecția de date</summary><fieldset disabled={busy || proposalDirty} className="annotation-identity"><legend>Identitate pentru dataset</legend>
      <label>Pacient pseudonim<input value={identity.patient_id || ''} disabled={dirty || Boolean(fixedIdentity)} maxLength={80} placeholder="participant_001" onChange={e => setIdentity({ ...identity, patient_id: e.target.value })} /></label>
      <label>Sursă / colecție<input value={identity.source_dataset_id || ''} disabled={dirty || Boolean(fixedIdentity)} maxLength={80} placeholder="carelink_personal" onChange={e => setIdentity({ ...identity, source_dataset_id: e.target.value })} /></label>
      <p className="carelink-help">Folosește același pseudonim pentru aceeași persoană în toate importurile; persoane diferite trebuie să aibă pseudonime diferite. Păstrează numele colecției la reimport.</p>
      <button className="secondary-button" disabled={dirty || !eventId || !identity.patient_id || !identity.source_dataset_id} onClick={open}>{document ? 'Redeschide episodul curent' : 'Deschide adnotarea episodului'}</button>
    </fieldset></details>);
  const modeSwitch = <button type="button" className="text-button annotation-mode-switch" disabled={busy || proposalDirty}
    onClick={() => setAdvanced(value => !value)}>{advanced ? 'Revenire la adnotarea simplă' : 'Editor avansat'}</button>;
  // Approval explicitly reviews the labels visible in the simple editor. Hidden facts
  // keep their own review requirements and must be checked in the advanced editor.
  const reviewedAnnotations = annotations.map(row => ({ ...row, reviewed: true,
    certainty: row.certainty === 'UNREVIEWED' ? 'UNCERTAIN' : row.certainty }));
  const simpleIssues = [];
  if (document) {
    if (facts.some(row => !row.reviewed)) simpleIssues.push('Ai fapte de verificat. Deschide editorul avansat pentru a le revizui.');
    if (document.linkage_status === 'needs_review' && !acknowledge) simpleIssues.push('Confirmă mai jos că ai reverificat contextul episodului.');
    if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)) simpleIssues.push('Corectează limba explicației în editorul avansat.');
    try { validateAnnotations(reviewedAnnotations, document.context); validateFacts(facts, text); }
    catch (error) { simpleIssues.push(`${error.message}. Verifică detaliile în editorul avansat.`); }
  }
  const markReviewed = row => ({ ...row, reviewed: true, certainty: row.certainty === 'UNREVIEWED' ? 'UNCERTAIN' : row.certainty });
  // Accepted classifier labels keep MACHINE_INFERRED provenance after review.
  const withModelLabels = (rows, accepted) => [...rows, ...accepted.filter(item => !rows.some(row => row.label === item.label))
    .map(item => ({ ...newAnnotation(item.label), source: 'MACHINE_INFERRED', certainty: 'UNREVIEWED', description: item.description }))];
  function acceptModelLabels(accepted) { setAnnotations(rows => withModelLabels(rows, accepted)); setDirty(true); }
  function acceptAndApprove(accepted) {
    if (simpleIssues.length) { acceptModelLabels(accepted); setMessage(simpleIssues[0]); return; }
    operation(async () => { await save('reviewed', withModelLabels(annotations, accepted).map(markReviewed)); setMessage('Episod aprobat cu etichetele acceptate.'); });
  }
  if (!advanced) return <section className="episode-annotation annotation-simple" aria-label="Adnotarea episodului" aria-busy={busy}>
    <div className="annotation-heading"><h3>Adnotează episodul</h3>{modeSwitch}</div>
    {document ? <>
      <div className="annotation-simple-context">
        <div><strong>{document.patient_id}</strong><span>{timeLabel(document.context.event.start_at)} – {timeLabel(document.context.event.end_at)}</span></div>
        <span className="annotation-state">{dirty ? 'Modificări nesalvate' : document.annotation_status === 'reviewed' ? 'Aprobat' : 'Ciornă'}</span>
      </div>
      {archived && <p className="carelink-help">Episod din arhivă. Intervalul de mai sus poate diferi de cel din grafic.</p>}
      <form onSubmit={event => { event.preventDefault(); if (busy || !annotations.length || simpleIssues.length) return;
        operation(async () => { await save('reviewed', reviewedAnnotations); setMessage('Episod aprobat și salvat.'); }); }}>
        <fieldset className="annotation-simple-fields" disabled={busy}>
          <div className="annotation-text"><label htmlFor={simpleExplanationId}>Explicație</label><textarea id={simpleExplanationId} rows={4} maxLength={12000}
            placeholder="Descrie ce observi și contextul cunoscut al episodului." value={text} onChange={e => {
              setText(e.target.value); setFacts(rows => rows.map(row => ({ ...row, reviewed: false })));
              setAnnotations(rows => rows.map(row => ({ ...row, reviewed: false, certainty: row.certainty === 'USER_CONFIRMED' ? 'UNCERTAIN' : row.certainty }))); setDirty(true);
            }} /></div>
          <ModelSuggestions document={document} selected={annotations.map(row => row.label)} disabled={busy}
            onAccept={acceptModelLabels} onAcceptAndApprove={acceptAndApprove} />
          <div className="annotation-simple-labels">
            <label htmlFor={simpleLabelsId}>Etichete</label><select id={simpleLabelsId} value="" onChange={e => { if (!e.target.value) return;
              setAnnotations(rows => [...rows, newAnnotation(e.target.value)]); setDirty(true);
            }}><option value="" disabled>Alege o etichetă…</option>{ANNOTATION_TAXONOMY.map(row =>
              <option key={row.label} value={row.label} disabled={annotations.some(item => item.label === row.label)}>{labelNames[row.label]}</option>)}</select>
            {annotations.length > 0 && <ul className="annotation-selected-labels" aria-label="Etichete selectate">{annotations.map((row, index) => <li key={row.label}>
              <span>{labelNames[row.label] || row.label}</span><button type="button" aria-label={`Elimină ${labelNames[row.label] || row.label}`}
                onClick={() => { setAnnotations(rows => rows.filter((_, i) => i !== index)); setDirty(true); }}>×</button>
            </li>)}</ul>}
          </div>
          {document.linkage_status === 'needs_review' && <label className="annotation-notice"><input type="checkbox" checked={acknowledge}
            onChange={e => { setAcknowledge(e.target.checked); setDirty(true); }} />Am reverificat contextul modificat al episodului.</label>}
          <div id={approvalHelpId} className="annotation-simple-help" aria-live="polite">
            {simpleIssues.map(issue => <p key={issue}>{issue}</p>)}
            <p>{annotations.length ? 'Prin aprobare confirmi explicația și etichetele afișate.' : 'Alege cel puțin o etichetă pentru aprobare. Explicația poate rămâne goală.'}</p>
          </div>
          <div className="annotation-actions annotation-simple-actions">
            <button type="submit" className="primary-button" aria-describedby={approvalHelpId}
              disabled={!annotations.length || simpleIssues.length > 0 || (!dirty && document.annotation_status === 'reviewed')}>Aprobă episodul</button>
            <button type="button" className="text-button" disabled={!dirty} onClick={() => operation(async () => { await save(); setMessage('Ciornă salvată.'); })}>Salvează ciorna</button>
            {dirty && <button type="button" className="text-button" onClick={() => operation(async () => {
              apply(await carelinkRequest('/api/annotations/get', { episode_id: document.episode_id })); setMessage('Modificările au fost abandonate.');
            })}>Renunță la modificări</button>}
          </div>
        </fieldset>
      </form>
      <EpisodeExplanation body={{ episode_id: document.episode_id }} resetKey={document.episode_id} dirty={dirty} />
    </> : <>
      {!eventId && !savedEpisodeId && <p className="carelink-help">Selectează un episod sau deschide unul din arhivă.</p>}
      {(!autoOpen || (!busy && message)) && eventId && identitySetup}
    </>}
    <p className="annotation-simple-status" role="status">{busy ? 'Se procesează…' : message}</p>
    {!savedEpisodeId && archiveTools}
  </section>;
  return <section className="episode-annotation" aria-label="Adnotarea episodului">
    <div className="annotation-heading"><h3>Adnotează episodul</h3>{modeSwitch}</div>
    <p className="annotation-intro">Adnotarea înseamnă să descrii contextul și să alegi etichetele potrivite. Salvarea construiește un set de exemple; nu antrenează modelul.</p>
    <ol className="annotation-steps"><li>Descrie ce știi</li><li>Alege și verifică etichetele</li><li>Salvează pentru export</li></ol>
    <details className="annotation-guide"><summary>Cum ajung adnotările la antrenare?</summary>
      <p>Episoadele sunt detectate automat din măsurători. Contextul lor este adnotat de tine; sugestiile AI sunt opționale și trebuie verificate.</p>
      <p>După aprobarea episoadelor, exportă exemplele. Aplicația nu are încă un pas de antrenare: salvarea, aprobarea și generarea sugestiilor nu modifică modelul.</p>
      <p>Pentru un model pe date numerice, asociezi features.csv cu annotations.csv prin episode_id. Separi persoanele între antrenare și evaluare, folosind patient_id. Nu folosi weak_labels.csv ca etichete de referință.</p>
      <p>În Replace-BG, dacă nu ai o relatare despre masă, efort sau bolus, nu inventa contextul din grafic. Poți alege „Nu cunosc contextul” sau „Date insuficiente”.</p>
    </details>

    {!eventId && !savedEpisodeId && <p>Selectează un episod din listă pentru o adnotare nouă sau deschide un episod deja salvat din arhivă.</p>}
    <p className="carelink-help">Păstrează observațiile, relatarea ta și ipotezele separat. Asocierea cu un episod nu confirmă o cauză medicală. Salvarea manuală funcționează fără AI.</p>
    {!savedEpisodeId && <AnnotationQueue dataset={sourceFormat === 'replace-bg' ? 'replace-bg' : undefined}
      disabled={busy || dirty || proposalDirty} revision={document?.revision} onOpen={id => operation(async () => {
        apply(await carelinkRequest('/api/annotations/get', { episode_id: id })); setArchived(true);
      })} onBusy={setBusy} />}
    {!savedEpisodeId && archiveTools}
    {!savedEpisodeId && identitySetup}
    {document && <fieldset disabled={busy} className="annotation-editor"><legend>{archived ? 'Snapshot din arhivă' : 'Adnotarea selectată'}</legend>
      <p>{document.patient_id} · {document.source_dataset_id} · {timeLabel(document.context.event.start_at)} – {timeLabel(document.context.event.end_at)}<br />Revizia {document.revision} · {document.annotation_status === 'reviewed' ? 'Episod revizuit' : 'Ciornă'}{dirty ? ' · modificări nesalvate' : ''}</p>
      {archived && <p className="carelink-help">Editezi snapshotul arhivat de mai sus, care poate diferi de episodul deschis în grafic.</p>}
      {document.linkage_status === 'needs_review' && <div className="annotation-notice"><strong>Observații sau limite schimbate la reimport</strong><p>Adnotările nu au fost transferate. Verifică snapshotul înainte de a-l aproba din nou. Exportul exclude etichetele sale din setul de referință până la reverificare.</p><label><input type="checkbox" checked={acknowledge} onChange={e => setAcknowledge(e.target.checked)} />Am reverificat acest snapshot și legătura lui cu episodul.</label></div>}
      {!savedEpisodeId && related.length > 0 && <details><summary>Snapshoturi suprapuse ({related.length})</summary><ul>{related.map(row => <li key={row.episode_id}>{timeLabel(row.start_at)} – {timeLabel(row.end_at)} · {row.episode_type} <button className="text-button" disabled={dirty || proposalDirty} onClick={() => operation(async () => { apply(await carelinkRequest('/api/annotations/get', { episode_id: row.episode_id })); setArchived(true); })}>Deschide snapshotul</button></li>)}</ul></details>}
      <details><summary>Observații originale și date lipsă</summary><p>{document.missing_information.join(', ')}</p><ul>{document.observed_patterns.map(row => <li key={row.label}>{row.label} · {sourceNames[row.source]} · fără atribuire cauzală</li>)}</ul><div className="annotation-observations"><ul>{document.context.observations.map(row => <li key={row.id}>{row.statement}<br /><small>{row.id}</small></li>)}</ul></div></details>
      <AnnotationProposal key={`${document.episode_id}:${document.revision}`} document={document}
        disabled={busy || dirty} onDirtyChange={setProposalDirty} onReview={body => operation(async () => {
          apply(await carelinkRequest('/api/annotations/review-suggestion', body));
          setMessage(body.decision === 'approved' ? 'Propunere aprobată și salvată. Relatarea ta a rămas separată.' : 'Propunere respinsă. Adnotările existente au fost păstrate.');
        })} />
      <button className="secondary-button" disabled={dirty || proposalDirty || document.annotation_status === 'reviewed'} onClick={() => operation(async () => {
        apply(await carelinkRequest('/api/annotations/suggest', { episode_id: document.episode_id, revision: document.revision }, undefined, ANNOTATION_REQUEST_TIMEOUT_MS));
        setMessage('Propunere pregătită. Verifică etichetele și justificarea înainte de aprobare.');
      })}>Propune adnotarea cu AI local</button>
      <p className="carelink-help">Funcționează și fără relatare. Folosește până la 3 exemple aprobate similare; nu antrenează modelul. Salvează mai întâi modificările manuale.</p>
      <details className="annotation-manual"><summary>Adnotare manuală și relatarea mea</summary><fieldset disabled={proposalDirty}>
      <label className="annotation-text">1. Ce știi despre acest episod?<textarea rows={5} maxLength={12000} placeholder="Scrie doar ce cunoști. Dacă ai doar graficul, poți lăsa explicația goală și alege „Nu cunosc contextul”." value={text} onChange={e => {
        setText(e.target.value); setFacts(rows => rows.map(row => ({ ...row, reviewed: false }))); setAnnotations(rows => rows.map(row => ({ ...row, reviewed: false, certainty: row.certainty === 'USER_CONFIRMED' ? 'UNCERTAIN' : row.certainty }))); setDirty(true);
      }} /></label>
      <details className="annotation-optional"><summary>Limba explicației</summary><label>Limba explicației<input value={language} maxLength={20} onChange={e => { setLanguage(e.target.value); setDirty(true); }} /></label>
      </details>
      <details className="annotation-optional"><summary>Opțional: fapte extrase din explicație ({facts.length}, {facts.filter(fact => !fact.reviewed).length} de verificat)</summary><p className="carelink-help">Nu trebuie să completezi această secțiune pentru o adnotare simplă. Dacă adaugi fapte, verifică fiecare citat înainte de aprobare.</p>
      {facts.length === 0 && <p className="carelink-help">Relatarea originală este păstrată mai sus. Poți extrage manual fapte și citate, fără a le considera observații CGM.</p>}
      {facts.map((fact, index) => <div className="annotation-item" key={index}><label>Fapt raportat<textarea value={fact.text} maxLength={2000} onChange={e => { setFacts(rows => rows.map((row, i) => i === index ? { ...row, text: e.target.value, reviewed: false } : row)); setDirty(true); }} /></label><label>Citat exact din explicație<textarea value={fact.quote} maxLength={2000} onChange={e => { setFacts(rows => rows.map((row, i) => i === index ? { ...row, quote: e.target.value, reviewed: false } : row)); setDirty(true); }} /></label><label><input type="checkbox" checked={fact.reviewed} onChange={e => { setFacts(rows => rows.map((row, i) => i === index ? { ...row, reviewed: e.target.checked } : row)); setDirty(true); }} />Am verificat relatarea, fără a confirma cauzalitatea</label><button className="text-button" onClick={() => { setFacts(rows => rows.filter((_, i) => i !== index)); setDirty(true); }}>Elimină faptul</button></div>)}
      <button className="secondary-button" onClick={() => { setFacts(rows => [...rows, { text: '', quote: '', source: 'USER_REPORTED', reviewed: false }]); setDirty(true); }}>Adaugă un fapt raportat</button>
      </details>
      <h4>2. Alege și verifică etichetele</h4><p className="carelink-help">Adaugă doar ce poți susține. Dacă nu ai context, folosește „Necunoscut / Nu pot determina”. Verifică fiecare etichetă înainte de salvarea finală.</p>
      <div className="annotation-actions"><label>Etichetă nouă<select value={label} onChange={e => setLabel(e.target.value)}>{ANNOTATION_TAXONOMY.map(row => <option key={row.label} value={row.label}>{labelNames[row.label]}</option>)}</select></label><button className="secondary-button" disabled={annotations.some(row => row.label === label)} onClick={() => { setAnnotations(rows => [...rows, newAnnotation(label)]); setDirty(true); }}>Adaugă eticheta</button><button className="secondary-button" disabled={annotations.some(row => row.label === 'UNKNOWN_CONTEXT')} onClick={() => { setAnnotations(rows => [...rows, newAnnotation('UNKNOWN_CONTEXT')]); setDirty(true); }}>Necunoscut / Nu pot determina</button></div>
      {annotations.map((row, index) => <div className="annotation-item" key={index}>
        <label>Etichetă<select value={row.label} onChange={e => changeAnnotation(index, { label: e.target.value, category: ANNOTATION_TAXONOMY.find(item => item.label === e.target.value).category })}>{ANNOTATION_TAXONOMY.map(item => <option key={item.label} value={item.label}>{labelNames[item.label]}</option>)}</select></label>
        <p className="carelink-help">{sourceNames[row.source]} · {certaintyNames[row.certainty]} · {row.reviewed ? 'Revizuită de utilizator' : 'Nerevizuită'}</p>
        {row.description && <p>{row.description}</p>}
        <details className="annotation-optional"><summary>Detalii: sursă, certitudine și dovezi</summary><label>Proveniență<select value={row.source} onChange={e => changeAnnotation(index, { source: e.target.value })}>{SOURCES.map(value => <option key={value} value={value}>{sourceNames[value]}</option>)}</select></label>
        <label>Certitudine<select value={row.certainty} onChange={e => changeAnnotation(index, { certainty: e.target.value })}>{CERTAINTIES.filter(value => value !== 'USER_CONFIRMED').map(value => <option key={value} value={value}>{certaintyNames[value]}</option>)}{row.certainty === 'USER_CONFIRMED' && <option value="USER_CONFIRMED">Informație confirmată de utilizator</option>}</select></label>
        <label>Statut cauzal<select value={row.causal_status} onChange={e => changeAnnotation(index, { causal_status: e.target.value })}>{CAUSAL_STATUSES.map(value => <option key={value} value={value}>{causalNames[value]}</option>)}</select></label>
        <label>Descriere<textarea maxLength={2000} value={row.description} onChange={e => changeAnnotation(index, { description: e.target.value })} /></label>
        <details><summary>Dovezi înregistrate ({row.evidence_references.length})</summary><div className="annotation-observations">{document.context.observations.map(observation => <label key={observation.id}><input type="checkbox" checked={row.evidence_references.includes(observation.id)} onChange={e => changeAnnotation(index, { evidence_references: e.target.checked ? [...row.evidence_references, observation.id] : row.evidence_references.filter(id => id !== observation.id) })} />{observation.statement}</label>)}</div></details>
        </details>
        <label><input type="checkbox" checked={row.reviewed} onChange={e => { setAnnotations(rows => rows.map((item, i) => i === index ? { ...item, reviewed: e.target.checked, certainty: (e.target.checked && item.certainty === 'UNREVIEWED') || (!e.target.checked && item.certainty === 'USER_CONFIRMED') ? 'UNCERTAIN' : item.certainty } : item)); setDirty(true); }} />Am revizuit această etichetă; nu confirmă o cauză medicală</label>
        {row.source === 'USER_REPORTED' && row.reviewed && <label><input type="checkbox" checked={row.certainty === 'USER_CONFIRMED'} onChange={e => { setAnnotations(rows => rows.map((item, i) => i === index ? { ...item, certainty: e.target.checked ? 'USER_CONFIRMED' : 'UNCERTAIN' } : item)); setDirty(true); }} />Confirm informația raportată</label>}
        <button className="text-button" onClick={() => { setAnnotations(rows => rows.filter((_, i) => i !== index)); setDirty(true); }}>Elimină eticheta</button>
      </div>)}
      <h4>3. Salvează exemplul</h4><p className="carelink-help">Ciorna păstrează lucrul în curs. Aprobarea include etichetele revizuite în exportul pentru antrenare, dacă episodul nu are context de reverificat.</p>
      <div id={approvalHelpId} className="annotation-approval-help" aria-live="polite">
        {approvalIssues.length > 0 ? <><strong>Pentru a aproba episodul:</strong><ul>{approvalIssues.map(issue => <li key={issue}>{issue}</li>)}</ul></> : <p>Toate etichetele și faptele sunt revizuite. Butonul salvează și explicația curentă.</p>}
      </div>
      <div className="annotation-actions"><button className="primary-button" aria-describedby={approvalHelpId} disabled={!canApprove || busy} onClick={() => operation(async () => { await save('reviewed'); setMessage('Exemplu aprobat și salvat. Etichetele sunt disponibile la export; modelul nu a fost antrenat.'); })}>Aprobă și salvează episodul</button><button className="secondary-button" onClick={() => operation(async () => { await save(); setMessage('Ciornă salvată.'); })}>Salvează ciorna</button><button className="secondary-button" disabled={dirty} onClick={() => operation(async () => setHistory((await carelinkRequest('/api/annotations/history', { episode_id: document.episode_id })).revisions))}>Istoric revizii</button></div>
      {explanationChanged && <p>Explicația modificată va fi salvată odată cu aprobarea. Revizuiește etichetele și faptele pentru această versiune a textului.</p>}
      </fieldset></details>
      <p role="status">{busy ? 'Se procesează local…' : message}</p>
      {dirty && <button className="text-button" onClick={() => operation(async () => { apply(await carelinkRequest('/api/annotations/get', { episode_id: document.episode_id })); setMessage('Modificările nesalvate au fost abandonate.'); })}>Renunță la modificările nesalvate și reîncarcă</button>}
      {history && <details open><summary>Istoric · {history.length} revizii</summary>{history.map(row => <details key={row.revision}><summary>Revizia {row.revision} · {row.saved_at}</summary><pre className="annotation-json">{JSON.stringify(row.document, null, 2)}</pre></details>)}</details>}
      {!savedEpisodeId && <button className="text-button" disabled={proposalDirty} onClick={() => setDeletePending(true)}>Șterge adnotarea și istoricul</button>}
      {deletePending && <div className="annotation-notice"><p>Ștergerea elimină acest snapshot și toate reviziile lui din baza locală. Exporturile deja descărcate se șterg separat.</p><button className="secondary-button" onClick={() => operation(async () => { await carelinkRequest('/api/annotations/delete', { episode_id: document.episode_id }); setDocument(null); setDirty(false); setArchive(null); setExports(null); setHistory(null); setDeletePending(false); setMessage('Adnotarea și istoricul au fost șterse.'); })}>Confirmă ștergerea</button><button className="text-button" onClick={() => setDeletePending(false)}>Anulează</button></div>}
    </fieldset>}
    {!document && <p role="status">{busy ? 'Se procesează local…' : message}</p>}
  </section>;
}
