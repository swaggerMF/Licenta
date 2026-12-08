// Romanian wording of the classifier inputs, so the evidence behind a label can be shown to the
// reader and given to the language model. Technical inputs (CGM coverage) have no wording and are
// skipped. Signal inputs are worded by the rule text itself (see evidenceText).
const r = value => Math.round(value);
const signed = value => `${value > 0 ? '+' : ''}${r(value)}`;
const offset = value => value < 0 ? `cu ${r(-value)} min înainte de începutul episodului` : `la ${r(value)} min după începutul episodului`;

export const FEATURE_TEXT = {
  initial_glucose: v => `glicemia la începutul episodului: ${r(v)} mg/dL`,
  min_glucose: v => `minimul din episod: ${r(v)} mg/dL`,
  max_glucose: v => `maximul din episod: ${r(v)} mg/dL`,
  duration_minutes: v => `episodul a durat ${r(v)} min`,
  slope_mean_mg_dl_min: v => `variația medie în episod: ${v.toFixed(1)} mg/dL pe minut`,
  slope_min_mg_dl_min: v => `cea mai rapidă scădere: ${v.toFixed(1)} mg/dL pe minut`,
  slope_max_mg_dl_min: v => `cea mai rapidă creștere: ${v.toFixed(1)} mg/dL pe minut`,
  observed_minutes_above_180: v => `${r(v)} min peste 180 mg/dL`,
  observed_minutes_below_70: v => `${r(v)} min sub 70 mg/dL`,
  missing_cgm_percentage: v => `${r(v)}% din episod fără date CGM`,
  recorded_bolus_count_pre_60m: v => `${r(v)} bolus(uri) în ora dinaintea episodului`,
  recorded_bolus_count_pre_240m: v => `${r(v)} bolus(uri) în cele 4 ore dinaintea episodului`,
  recorded_bolus_units_pre_240m: v => `${Math.round(v * 10) / 10} U de bolus în cele 4 ore dinaintea episodului`,
  recorded_carbs_g_pre_240m: v => `${r(v)} g carbohidrați înregistrați în cele 4 ore dinaintea episodului`,
  minutes_since_last_recorded_bolus_within_240m: v => `ultimul bolus cu ${r(v)} min înainte de episod`,
  minutes_since_last_recorded_carbs_within_240m: v => `ultima masă înregistrată cu ${r(v)} min înainte de episod`,
  bolus_anchor_offset_minutes: v => `bolusul cel mai apropiat de episod: ${offset(v)}`,
  bolus_anchor_units: v => `bolusul cel mai apropiat de episod: ${Math.round(v * 10) / 10} U`,
  glucose_before_bolus: v => `glicemia în momentul bolusului: ${r(v)} mg/dL`,
  pre_bolus_delta_30m: v => `în cele 30 min dinaintea bolusului glicemia a variat cu ${signed(v)} mg/dL`,
  pre_bolus_delta_60m: v => `în ora dinaintea bolusului glicemia a variat cu ${signed(v)} mg/dL`,
  pre_bolus_slope_30m: v => `înainte de bolus glicemia varia cu ${v.toFixed(1)} mg/dL pe minut`,
  pre_bolus_slope_60m: v => `în ora dinaintea bolusului glicemia varia cu ${v.toFixed(1)} mg/dL pe minut`,
  pre_bolus_rising_fraction_30m: v => `glicemia urca în ${r(v * 100)}% din cele 30 min dinaintea bolusului`,
  pre_bolus_rising_fraction_60m: v => `glicemia urca în ${r(v * 100)}% din ora dinaintea bolusului`,
  post_bolus_peak_rise_120m: v => `în 2 ore după bolus glicemia a urcat cu cel mult ${signed(v)} mg/dL`,
  post_bolus_time_to_peak_120m: v => `vârful după bolus la ${r(v)} min`,
  post_bolus_max_rise_slope_120m: v => `cea mai rapidă creștere după bolus: ${v.toFixed(1)} mg/dL pe minut`,
  post_bolus_return_within_30_240m: v => v ? 'în 4 ore glicemia a revenit lângă valoarea de la bolus' : 'în 4 ore glicemia nu a revenit lângă valoarea de la bolus',
  post_bolus_time_to_return_240m: v => `revenire lângă valoarea de la bolus după ${r(v)} min`,
  post_bolus_end_delta_240m: v => `la 4 ore după bolus: ${signed(v)} mg/dL față de bolus`,
  post_bolus_hypo_observed_240m: v => v ? 'hipoglicemie în cele 4 ore după bolus' : 'fără hipoglicemie în cele 4 ore după bolus',
  post_bolus_additional_bolus_count_240m: v => `încă ${r(v)} bolus(uri) în cele 4 ore după bolus`,
  post_bolus_recorded_carbs_count_240m: v => `${r(v)} masă(mese) înregistrată(e) în cele 4 ore după bolus`,
};

// A missing count means nothing was recorded, which is itself evidence.
const MISSING_TEXT = {
  recorded_bolus_count_pre_60m: 'niciun bolus înregistrat în ora dinaintea episodului',
  recorded_bolus_count_pre_240m: 'niciun bolus înregistrat în cele 4 ore dinaintea episodului',
  recorded_carbs_g_pre_240m: 'nicio masă înregistrată în cele 4 ore dinaintea episodului',
  bolus_anchor_offset_minutes: 'niciun bolus aproape de începutul episodului',
  post_bolus_additional_bolus_count_240m: 'niciun alt bolus în cele 4 ore după bolus',
  post_bolus_recorded_carbs_count_240m: 'nicio altă masă înregistrată în cele 4 ore după bolus',
};

// Readable evidence for one label: present rule signals use their own text; at most `limit` lines.
export function evidenceText(evidence, signals = [], limit = 3) {
  const lines = [];
  for (const { feature, value } of evidence) {
    let text = null;
    if (feature.startsWith('signal_')) {
      if (value === 1) text = signals.find(s => `signal_${s.code.toLowerCase()}` === feature)?.text ?? null;
    } else if (value === null) text = MISSING_TEXT[feature] ?? null;
    else text = FEATURE_TEXT[feature]?.(value) ?? null;
    if (text && !lines.includes(text)) lines.push(text);
    if (lines.length >= limit) break;
  }
  return lines;
}
