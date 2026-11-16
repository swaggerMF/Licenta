import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { groupDays, mergeEntries, stats } from './data.js';
import { summary as rangeSummary } from './analytics.js';
import { Settings, Explanations } from './Settings.jsx';
import { RangeSummary, DayInsights } from './Insights.jsx';
import CareLinkPanel from './CareLinkPanel.jsx';
import TedMascot from './TedMascot.jsx';
import { ChevronLeft, ChevronRight } from './Icons.jsx';
import { carelinkRequest } from './carelink-api.js';
import { STANDALONE } from './platform.js';
import './styles.css';
const TrainingLab = React.lazy(() => import('./TrainingLab.jsx'));
const ClassifierLab = React.lazy(() => import('./ClassifierLab.jsx'));

const EMPTY = [];
const WEEKDAYS = ['Lun', 'Mar', 'Mie', 'Joi', 'Vin', 'Sâm', 'Dum'];
const dateKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const localDate = key => new Date(`${key}T12:00:00`);
const monthLabel = date => date.toLocaleDateString('ro-RO', { month: 'long', year: 'numeric' });
const dayLabel = key => localDate(key).toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function App() {
  const readPage = () => ['setari', 'explicatii'].includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'dashboard';
  const [page, setPage] = useState(readPage);
  const [hours, setHours] = useState(() => { try { return localStorage.getItem('ted-insulin-hours') || ''; } catch { return ''; } });
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    const change = () => setPage(readPage());
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  function changeHours(value) {
    setHours(value);
    try { localStorage.setItem('ted-insulin-hours', value); setStorageError(false); }
    catch { setStorageError(true); }
  }
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#111c28' : '#287da8';
  }, [theme]);
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('ted-theme', next); } catch {}
    setTheme(next);
  }
  const [entries, setEntries] = useState([]);
  const [selected, setSelected] = useState('');
  const [month, setMonth] = useState(new Date());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [entered, setEntered] = useState(false);
  const fileRef = useRef(null);
  const dataLoaded = useRef(false);
  const scrollToToday = useRef(false);
  useEffect(() => {
    if (!scrollToToday.current) return;
    scrollToToday.current = false;
    const day = document.querySelector('.day-cell.selected');
    day?.focus({ preventScroll: true });
    day?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [selected, month]);
  const days = useMemo(() => groupDays(entries), [entries]);
  const keys = useMemo(() => [...days.keys()].sort(), [days]);
  const selectedEntries = days.get(selected) || EMPTY;
  const ceiling = useMemo(() => Math.max(400, Math.ceil(entries.reduce((max, entry) => Math.max(max, entry.bg ?? 0), 0) / 100) * 100), [entries]);

  function loadEntries(data, { focus = true, focusDate } = {}) {
    dataLoaded.current = true;
    const latest = focusDate || data.reduce((latest, entry) => entry.date > latest ? entry.date : latest, '');
    setEntries(current => focus ? mergeEntries(current, data) : mergeEntries(data, current));
    if (focus && latest) {
      setSelected(latest);
      setMonth(new Date(localDate(latest).getFullYear(), localDate(latest).getMonth(), 1));
    }
    setError('');
  }
  useEffect(() => {
    let active = true;
    // Android: data previously imported on this phone. Desktop: data.json from scripts/export-data.mjs.
    const initial = STANDALONE
      ? carelinkRequest('/api/carelink/entries').then(result => result.entries)
      : fetch(`${import.meta.env.BASE_URL}data.json`).then(response => {
        if (!response.ok) throw new Error('Datele locale nu au putut fi încărcate. Poți importa un CSV.');
        return response.json();
      });
    initial.then(data => { if (active) loadEntries(data, { focus: !dataLoaded.current }); })
      .catch(() => {
        if (active && !dataLoaded.current) setError('Datele inițiale nu au putut fi încărcate. Verifică dacă aplicația locală rulează sau importă un CSV.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function importFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      // Initialize the local session cookie, including when importing immediately after startup.
      await carelinkRequest('/api/carelink/status');
      const result = await carelinkRequest('/api/import', { csv: await file.text() });
      loadEntries(result.entries, { focusDate: result.importedLatest });
      setEntered(true);
    }
    catch (reason) { setError(reason.message); }
    finally { setImporting(false); event.target.value = ''; }
  }
  function changeMonth(delta) {
    const next = new Date(month.getFullYear(), month.getMonth() + delta, 1);
    setMonth(next);
    const prefix = dateKey(next).slice(0, 7);
    setSelected(keys.find(key => key.startsWith(prefix)) || dateKey(next));
  }
  function selectDay(key) {
    setSelected(key);
    setMonth(new Date(localDate(key).getFullYear(), localDate(key).getMonth(), 1));
  }
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cellCount = Math.ceil((offset + length) / 7) * 7;
  const selectedIndex = keys.indexOf(selected);
  const previousDay = keys.filter(key => key < selected).at(-1);
  const nextDay = keys.find(key => key > selected);

  return <div className="app">
    <button className="theme-toggle" onClick={toggleTheme} aria-label="Mod întunecat" aria-pressed={theme === 'dark'} title={theme === 'dark' ? 'Activează modul luminos' : 'Activează modul întunecat'}>
      <svg className="theme-icon theme-icon-sun" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
      </svg>
      <svg className="theme-icon theme-icon-moon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20.5 13A8.5 8.5 0 0 1 11 3.5 8.5 8.5 0 1 0 20.5 13Z" />
      </svg>
    </button>
    {!entered && <header className="welcome-header"><a className="welcome-wordmark" href="#" aria-label="TeD, pagina principală">TeD<span>Companion pentru diabetul de tip 1</span></a></header>}
    <main className={entered ? '' : 'entry-page'}>
      <section className={entered ? 'page-heading' : 'entry-heading'}>
        <div className={entered ? 'ted-brand ted-dashboard-brand' : 'ted-brand'}>
          {entered && <TedMascot onToday={() => { scrollToToday.current = true; selectDay(dateKey(new Date())); }} />}
          <div>
          {entered ? <><h1>TeD</h1><p className="ted-dashboard-caption">Your Type 1 bear analyst</p></> : <><h1 className="welcome-title">Datele tale.<br />O perspectivă <em>mai clară.</em></h1><p className="ted-tagline">Un mic companion pentru imaginea de ansamblu. Explorează glicemia, mesele și insulina, zi cu zi.</p></>}
          </div>
        </div>

        <div className="import-controls">{!STANDALONE && <CareLinkPanel onAuthenticated={() => setEntered(true)} onEntries={(data, options) => { loadEntries(data, options); setEntered(true); }} />}<button className={entered ? 'secondary-button' : 'secondary-button entry-import'} onClick={() => fileRef.current.click()} disabled={loading || importing}>{importing ? 'Se importă…' : 'Importă CSV'}</button><input ref={fileRef} className="visually-hidden" aria-label="Importă fișier CSV" type="file" accept={STANDALONE ? '.csv,text/csv,text/comma-separated-values,application/csv,application/vnd.ms-excel,text/plain' : '.csv,text/csv'} onChange={importFile} /></div>
        {!entered && entries.length > 0 && <button className="text-button entry-continue" onClick={() => setEntered(true)}>Continuă cu datele încărcate <span aria-hidden="true">↗</span></button>}
        {!entered && <a className="training-link" href="./training.html" {...(STANDALONE ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>Laborator de date · fereastră separată ↗</a>}
        {!entered && <p className="welcome-note">{STANDALONE ? 'Exportă CSV-ul din CareLink și importă-l pentru a începe. Datele rămân pe telefon.' : 'Conectează CareLink sau importă un fișier CSV pentru a începe.'}</p>}
      </section>
      {!entered && <aside className="welcome-art" aria-label="Fă cunoștință cu TeD"><div className="mascot-orbit"><img src={`${import.meta.env.BASE_URL}images/ted-bear.png`} alt="TeD, ursulețul tău cu o pompă de insulină" width="1254" height="1254" fetchPriority="high" /></div><div className="mascot-caption"><div><strong>Fă cunoștință cu TeD.</strong><span>Your Type 1 bear analyst</span></div></div></aside>}
      {!entered && <footer className="welcome-footer"><span>Un pic de context pentru fiecare zi.</span><span>Calendar · Tendințe · Episoade</span></footer>}
      {entered && <nav className="dashboard-nav" aria-label="Navigare principală">{[['dashboard', 'Dashboard'], ['setari', 'Setări'], ['explicatii', 'Explicații']].map(([key, label]) => <a key={key} href={`#${key}`} aria-current={page === key ? 'page' : undefined}>{label}</a>)}<a className="training-link" href="./training.html" {...(STANDALONE ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>Laborator de date ↗</a></nav>}
      {entered && page === 'setari' && <Settings hours={hours} onHoursChange={changeHours} storageError={storageError} onDataCleared={() => { setEntries([]); setSelected(''); }} />}
      {entered && page === 'explicatii' && <Explanations />}
      <div hidden={entered && page !== 'dashboard'}>
      {error && <div className="error" role="alert">{error}</div>}
      {entered && (loading ? <div className="empty-state" role="status">Se încarcă măsurătorile…</div> : !entries.length ? <div className="empty-state"><h2>{STANDALONE ? 'Importă un export CareLink.' : 'Alege perioada din CareLink.'}</h2><p>{STANDALONE ? 'Folosește „Importă CSV” cu fișierul exportat din CareLink.' : 'Deschide „CareLink · Alege perioada” sau importă un CSV.'}</p></div> : <>
        <div className="dashboard-layout">
          <div className="dashboard-primary">
        <section className="detail-panel day-focus" aria-label="Detaliile zilei selectate">
          <div className="panel-heading"><div><p className="section-eyebrow">Privire asupra zilei</p><h2 className="selected-title">{dayLabel(selected)}</h2></div><div className="day-navigation"><button className="icon-button" disabled={!previousDay} aria-label="Ziua precedentă cu date" onClick={() => selectDay(previousDay)}><ChevronLeft /></button><span>{selectedIndex >= 0 ? `${selectedIndex + 1} / ${keys.length}` : 'Fără date'}</span><button className="icon-button" disabled={!nextDay} aria-label="Ziua următoare cu date" onClick={() => selectDay(nextDay)}><ChevronRight /></button></div></div>
          {selectedEntries.length ? <><DayInsights key={selected} entries={entries} selected={selected} ceiling={ceiling} hours={hours} /></> : <div className="empty-day">Nu există măsurători pentru această zi. Selectează o zi marcată în calendar.</div>}
        </section>
          </div>
          <aside className="dashboard-sidebar" aria-label="Calendar și tendințe">
        <section className="calendar-panel" id="calendar" aria-label="Calendar glicemic">
          <div className="panel-heading"><div className="month-title"><h2>{monthLabel(month)}</h2></div><div className="month-navigation"><button className="icon-button" aria-label="Luna precedentă" onClick={() => changeMonth(-1)}><ChevronLeft /></button><button className="icon-button" aria-label="Luna următoare" onClick={() => changeMonth(1)}><ChevronRight /></button></div></div>
          <div className="weekdays">{WEEKDAYS.map(day => <span key={day}>{day}</span>)}</div>
          <div className="calendar-grid">
            {Array.from({ length: cellCount }, (_, index) => {
              const date = new Date(month.getFullYear(), month.getMonth(), index - offset + 1);
              const key = dateKey(date);
              const currentMonth = date.getMonth() === month.getMonth();
              const readings = days.get(key) || EMPTY;
              const summary = stats(readings);
              const range = rangeSummary(readings);
              const tir = range?.tir;
              return <button key={key} className={`day-cell ${currentMonth ? '' : 'outside'} ${selected === key ? 'selected' : ''} ${summary ? 'has-data' : ''}`} onClick={() => selectDay(key)} aria-pressed={selected === key} aria-label={`${dayLabel(key)}, ${summary ? `media ${summary.mean} mg/dL${tir == null ? '' : `, ${Math.round(tir)}% în interval`}` : 'fără date'}`}>
                <div className="day-header"><span className="day-number">{date.getDate()}</span>{range && <span className="day-bar" aria-hidden="true"><i data-zone="low" style={{ flexGrow: range.low }} /><i data-zone="ok" style={{ flexGrow: range.tir }} /><i data-zone="high" style={{ flexGrow: range.high }} /></span>}</div>

              </button>;
            })}
          </div>
          <div className="calendar-key"><span><i data-zone="low" />sub 70</span><span><i data-zone="ok" />70–180</span><span><i data-zone="high" />peste 180</span></div>
          <div className="calendar-footer"><button className="text-button" onClick={() => selectDay(keys.at(-1))}>Ultima zi cu date →</button></div>
        </section>
            <RangeSummary entries={entries} selected={selected} />
          </aside>
        </div>

      </>)}
      </div>
    </main>
  </div>;
}

createRoot(document.getElementById('root')).render(window.location.pathname.endsWith('/classifier.html')
  ? <React.Suspense fallback={<p role="status">Se deschide analiza clasificatorului…</p>}><ClassifierLab /></React.Suspense>
  : window.location.pathname.endsWith('/training.html')
  ? <React.Suspense fallback={<p role="status">Se deschide laboratorul…</p>}><TrainingLab /></React.Suspense>
  : <App />);
