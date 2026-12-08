// Romanian meaning of each annotation label, sent to the language model so it does not
// guess (e.g. OVERESTIMATION = too many carbs declared = too much insulin, not too little).
// Duration rules match the labeling rubric agreed for taxonomy 1.3.
export const LABEL_GLOSSARY = Object.freeze({
  CARBOHYDRATE_UNDERESTIMATION: 'Carbohidrații declarați au fost mai puțini decât cei mâncați, deci s-a dat prea puțină insulină pentru masă; urmează hiperglicemie după masă.',
  CARBOHYDRATE_OVERESTIMATION: 'Carbohidrații declarați au fost mai mulți decât cei mâncați, deci s-a dat prea multă insulină pentru masă; glicemia coboară sub nivelul de dinainte de masă sau în hipoglicemie.',
  UNRECORDED_MEAL: 'Creștere de tip masă fără carbohidrați înregistrați: masă sau gustare nedeclarată, de obicei fără bolus.',
  BOLUS_AT_MEAL_START: 'Bolusul a fost dat la începutul mesei, fără așteptare; creșterea apare la 15–30 de minute după bolus și rămâne moderată.',
  BOLUS_BEFORE_MEAL: 'Bolusul a fost dat cu mult înainte de masă (sau masa a întârziat); glicemia scade după bolus înainte să crească, cu risc de hipoglicemie înainte de masă.',
  BOLUS_AFTER_MEAL: 'Bolusul a fost dat prea târziu față de masă: odată cu masa, fără timp de așteptare, sau după ce masa începuse; urmează un vârf rapid după masă. Este o problemă de moment al bolusului, nu de doză: soluția e bolusul mai devreme, nu mai puțină insulină.',
  MULTIPLE_BOLUSES: 'Mai multe bolusuri în intervalul relevant (mese succesive sau corecții); efectele insulinei se suprapun.',
  SUSPECTED_INFUSION_ISSUE: 'Hiperglicemie prelungită care nu răspunde la bolusurile de corecție; suspiciune de problemă la setul de infuzie, cateter sau insulină.',
  SUSPECTED_RESIDUAL_INSULIN_HYPO: 'Hipoglicemie produsă de insulina încă activă de la bolusuri anterioare (insulină la bord).',
  EXERCISE_REPORTED: 'Utilizatorul a raportat efort fizic în jurul episodului.',
  SUSPECTED_HYPO_OVERCORRECTION_HYPER: 'Hiperglicemie apărută după tratarea unei hipoglicemii cu prea mulți carbohidrați (efect de rebound).',
  TRANSIENT_HYPO: 'Hipoglicemie scurtă (cel mult 120 de minute sub 70) care se rezolvă.',
  TRANSIENT_HYPER: 'Hiperglicemie scurtă care nu e legată clar de o masă.',
  TRANSIENT_POST_MEAL_HYPER: 'Hiperglicemie după masă care revine sub 180 în cel mult 120 de minute și nu stă peste 250 mai mult de 15 minute.',
  PERSISTENT_POST_MEAL_HYPER: 'Hiperglicemie după masă care stă peste 180 mai mult de 120 de minute sau peste 250 cel puțin 15 minute.',
  POST_BOLUS_HYPO: 'Hipoglicemie care urmează unui bolus, de obicei în 2–4 ore.',
  PROLONGED_HYPO: 'Hipoglicemie care durează mai mult de 120 de minute sub 70.',
  COMPLEX_GLYCEMIC_EXCURSION: 'Oscilații repetate între hipoglicemie și hiperglicemie în câteva ore, fără o cauză unică.',
  UNKNOWN_CONTEXT: 'Cauza nu poate fi stabilită din datele disponibile.',
  INSUFFICIENT_DATA: 'Datele (CGM sau tratamente) sunt prea incomplete pentru o interpretare.',
  MULTIPLE_POSSIBLE_EXPLANATIONS: 'Mai multe explicații sunt la fel de plauzibile.',
});

export function glossaryText(labels) {
  return labels.map(label => `- ${label}: ${LABEL_GLOSSARY[label] ?? 'fără definiție'}`).join('\n');
}
