import React from 'react';

export function Settings({ hours, onHoursChange, storageError }) {
  const valid = hours !== '' && Number(hours) > 0 && Number(hours) <= 24;
  return <section className="settings-page detail-panel" aria-labelledby="settings-title">
    <div className="panel-heading"><h2 id="settings-title">Setări</h2></div>
    <div className="settings-row"><div><label htmlFor="insulin-duration">Durata activă a insulinei</label><p>Folosită pentru estimarea insulinei active.</p></div><div className="duration-input"><input id="insulin-duration" type="number" min="0.1" max="24" step="any" placeholder="—" value={hours} aria-invalid={hours !== '' && !valid} aria-describedby="duration-status" onChange={e => onHoursChange(e.target.value)} /><span>ore</span></div></div>
    <p id="duration-status" className="settings-status" role="status">{hours === '' ? 'Introdu durata pentru a activa estimările.' : !valid ? 'Introdu o valoare mai mare de 0 și de cel mult 24 ore.' : storageError ? 'Salvat doar pentru această sesiune.' : 'Salvat automat pe acest dispozitiv.'}</p>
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
