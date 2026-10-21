# Dashboard analytics

The daily summary and the 14-day, 90-day, and custom summaries use valid, positive glucose readings, deduplicated by device-local timestamp. Presets end on the selected calendar day and include both endpoints. The UI reports the number of days containing readings so partial exports are visible.

TIR is the percentage of recorded glucose samples between 70 and 180 mg/dL, inclusive. This is a sample-based estimate of time in range, not an interpolation through missing readings. CV is population standard deviation divided by the unrounded mean, multiplied by 100. No data produces an unavailable metric rather than zero.

Episodes are observed sequences below 70 or above 180 mg/dL. An in-range reading, missing sensor value, or gap greater than 15 minutes breaks the sequence. There is no minimum-duration qualification. Duration is the interval between first and last observed readings, so a single reading has zero observed duration. Episodes spanning midnight are listed on each overlapping day. The dialog initially shows 90 minutes before and after onset; both endpoints can be changed, including across dates.

Pump sections of CareLink exports now preserve recorded carbohydrate inputs and delivered bolus amounts. Selected or suggested insulin amounts are not treated as delivered. The C++ sensor parser is unchanged; shared JavaScript treatment parsing enriches its output for initial data generation, imports, and CareLink downloads. Meals contain the carbohydrate entry available in the export, not food names. Sensor-only exports have no treatment details. Reimport a CSV containing a Pump section to populate an older dataset.

Users enter their insulin active duration; there is no assumed default. It persists in browser local storage. For a bolus D delivered t hours before the inspected time, the illustrative residual is D × (1 − t / duration), when 0 ≤ t < duration, otherwise zero. Residuals from all recorded boluses, including previous days, are summed. Basal insulin is excluded. Extended boluses are treated at the recorded timestamp rather than modeled across their delivery duration. Missing dose history can underestimate the result. This linear model is not a pump algorithm or a dosing recommendation.

References used to check terminology:
- [NIDDK: clinical CGM targets and TIR](https://www.niddk.nih.gov/health-information/professionals/diabetes-discoveries-practice/clinical-targets-for-continuous-glucose-monitoring-data)
- [Medtronic: active insulin time](https://origin.medtronicdiabetes.com/customer-support/minimed-780g-system-support/adjusting-active-insulin-time)

Validation: `npm test` and `npm run build` from frontend. Analytics tests cover thresholds, missing data, sample deduplication, CV, midnight episodes, prior-day insulin, expired/future doses, and decimal-comma pump imports.

CareLink `CLOSED_LOOP_AUTO_INSULIN` rows are excluded from bolus markers and active-insulin calculations: the local export contains one midnight total per day, not individual delivery times. Legacy entries with this source are also removed during merging. Real boluses are not filtered by dose size or midnight timestamp.
