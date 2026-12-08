# Local episode classifier

## Default model since 2026-12-07: per type + rule signals (`per-type-signals`)

`python3 frontend/ml/experiments.py` now trains `--feature-set per-type-signals`: the per-type model
below plus 12 binary inputs, one per rule signal from `src/episode-timeline.js` (`SIGNAL_CODES`,
e.g. `signal_late_bolus`, `signal_too_much_insulin`). The rules encode the labeling rubric; the
classifier learns from the reviewed labels how much each rule counts. Same benchmark (`de2db19c913d`,
176 training / 25 validation episodes): macro-F1 0.30 → 0.37, micro-F1 0.55 → 0.61, exact match
0.08 → 0.16, top-1 0.64, top-3 0.96 → 0.92. The classifier is the main source of the cause in AI
explanations (`src/episode-explanation.js`): its proposals plus the inputs that pushed each score up
(`labelEvidence` in `src/classifier-model.js`, worded by `src/classifier-evidence.js`). The published
model is bundled into the Android app as well.

## Default model: one per episode type, tuned thresholds (`per-type`)

`python3 frontend/ml/experiments.py` now trains `--feature-set per-type` by default:

- **Routing by episode type.** The detected type (HYPER/HYPO) is known, so a separate
  logistic model is fitted for each type. A hypo can no longer receive hyper labels.
- **Rare labels are not modeled.** Labels with fewer than 3 positives within a type get
  score 0 for that type and stay manual-only. Annotate more examples to activate them.
- **Per-label thresholds.** Each label's threshold maximizes F1 on leave-one-participant-out
  predictions computed on training participants only (grid 0.05–0.90). Validation and
  reserved participants are never used. The fixed 0.5 hid most correct labels, because the
  scores of an imbalanced 19-label problem rarely exceed 0.5.
- **Ranking metrics.** Reports add `top1_hit`, `top3_hit` and `recall_at_3`, which describe the
  approve/reject workflow better than exact match.

Same benchmark (`c9a5d3e48f42`, 104 training / 25 validation episodes), run
`20261115T111025865281Z-3c6a36cd` vs. the previous `bolus-curve` run: recall 0.18 → 0.69,
micro-F1 0.29 → 0.50, macro-F1 0.08 → 0.24, top-1 0.48 → 0.56, top-3 0.88 (unchanged),
exact match 0.12 → 0.04 (more labels are proposed). This variant was chosen after
comparing a few configurations on this validation set, so these numbers are optimistic. Confirm
on a participant that was never looked at (see below).

## Versioned model (`frontend/models/`)

Runs live in `.private/` and are not committed. To share a chosen model through git:

```
npm run model:publish            # newest completed per-type run
npm run model:publish -- <run_id>
```

This writes `frontend/models/episode-classifier.json`: weights, thresholds, the
validation/reserved participant lists (still needed to block suggestions for them) and
the run's hashes. Training rows, predictions and validation inputs are not copied.
The server uses a local per-type run when one exists, otherwise the bundled file,
so suggestions work right after cloning. Republish and commit after retraining.

## Approve/reject annotation with model suggestions

The simple annotation editor asks `/api/annotations/model-suggestions` for the newest
completed `per-type` run and scores the open episode in JavaScript
(`src/classifier-model.js`, identical to the Python scores). It lists the proposed labels
(above threshold) and up to 3 alternatives, each with accept (✓) / reject (✗), plus
**Acceptă propunerile și aprobă**. Within mutually exclusive pairs (transient/persistent
post-meal hyper, transient/prolonged hypo, carb under/overestimation) only the stronger
label is proposed.

Accepted labels keep `source: MACHINE_INFERRED` and a description containing the run id,
so model-assisted labels can be separated later. **Validation and reserved participants never
receive suggestions**: their labels must stay independent of the model, otherwise the
benchmark measures agreement with the model (automation bias). Retrain after each batch
so new labels feed the next suggestions. Not available in Android standalone mode.

## Review experiments in the application

Open `http://localhost:5173/classifier.html` while the development server is running,
or follow **Analizează clasificatorul și erorile** from the data laboratory.
The page reads completed experiments, shows fixed-evaluation metrics, label-level
errors, the current saved CGM context and the original prediction scores.
Use the embedded annotation editor to correct the selected episode explicitly.
Past reports and predictions are never rewritten. Corrections to validation labels
require a new benchmark as described below.

Analysis notes are saved separately under `.private/classifier-experiments/review-notes/`
for each run and episode. They are review aids, not training labels. The page does
not run training; run the CLI, then refresh the results. This page requires the
desktop local server and is not available in Android standalone mode.

## Fixed validation and experiment history (recommended)

The default feature set is now `bolus-curve`: the original features plus glucose
trajectory before and after a recorded immediate bolus. `--feature-set baseline`
reproduces the original feature set; `--feature-set pre-bolus` isolates the preceding
curve. Threshold (0.5), regularization (0.1) and optimization remain fixed.

The anchor is the immediate bolus closest to episode onset in [-120,+60] minutes,
bounded by episode end. No basal rate or extended bolus is treated as an immediate
dose. This heuristic does not identify the real meal. Features include glucose
change, OLS slope, rising-interval fraction and observed coverage in the preceding
30/60 minutes. Trends need at least 80% observed coverage and no internal gaps
over 10 minutes. Conflicting CGM samples at one timestamp are unknown.

Post-bolus features describe the rise/peak in 120 minutes and return within 240
minutes, relative to the last CGM sample no more than 10 minutes before bolus.
A return means a rise >30 mg/dL followed by at least 15 contiguous observed minutes
within ±30 mg/dL of that baseline. A missing return is unknown unless follow-up has
at least 90% coverage and extends to within 10 minutes of the four-hour endpoint.
Recorded later boluses/carbohydrates and observed hypoglycemia are separate features;
absence of treatment records is not evidence of no treatment. These are retrospective
shape descriptors, not a determination of dose adequacy, meal timing or medical cause.

Feature extensions freeze their added validation inputs and context hashes in a
separate immutable supplement; original benchmark files and runs are preserved.
Reports record the variant and input hash. New runs preserve expanded validation
inputs for inspection in the analysis page.

After corrections to validation labels, a new benchmark can be selected with
`--benchmark NAME.json`. `--activate` makes that existing benchmark the default for
future runs via `active-benchmark.json`. The current corrected benchmark keeps the
same 25 validation episode IDs; both variants were retrained on the same 104 training
episodes and scored on the same corrected labels. Original results remain available,
but should not be directly compared with the corrected benchmark.

The initialized benchmark uses participant `replace-bg-14` for repeated validation
and reserves `replace-bg-2` without training or scoring it. Participants 7 and 5
initially train the model. New participants automatically enter training, so reserve
any future final-test participant **before** adding their annotations. To change
reserved participants, initialize a new benchmark in a separate `--output` directory;
scores across benchmark identities must not be treated as directly comparable.
Participant 2 was already part of the exploratory evaluation, so it is not a pristine
unseen final test. A new prospectively reserved participant is preferable for that.

```sh
# Repeat after new training annotations:
python3 frontend/ml/experiments.py
# View every completed experiment and deltas against its predecessor:
python3 frontend/ml/experiments.py --history
```

For a separate benchmark, initialize once (existing files cannot be overwritten):

```sh
python3 frontend/ml/experiments.py --output /path/to/new-benchmark --init \
  --validation-patient replace-bg-14 --reserve-patient replace-bg-2
```

The benchmark freezes validation episode features, labels and IDs, plus the label
vocabulary. All episodes from validation/reserved participants are excluded from
training, including newly annotated episodes. New validation episodes do not change
the benchmark. Editing/deleting/unapproving a frozen episode stops the experiment;
create a new benchmark if corrections are necessary. New training labels outside
the frozen vocabulary are reported but not scored. Labels with no validation support
have F1=0; examine per-label support alongside macro-F1.

Artifacts live in ignored `.private/classifier-experiments/`: `benchmark.json` and
one unique `runs/<run-id>/` directory per experiment. Each run preserves its fitted
model (training participants only), training feature rows, benchmark snapshot,
validation predictions and report. Reports include both trivial baselines, per-label
and per-participant scores, data/code hashes and deltas. A report is written last,
so interrupted runs are absent from history. No existing run is overwritten.

Positive deltas on the same benchmark are evidence of improvement on those fixed
examples, not proof of statistical significance or generalization. Repeated validation
guides development; it is not the final test. With one validation participant, score
stability across people cannot yet be established. Earlier leave-one-participant-out
scores use a different protocol and are not directly comparable.

To predict using an experiment model:

```sh
python3 frontend/ml/classifier.py --output frontend/.private/classifier-experiments/runs/RUN_ID --predict /path/to/feature-rows.json
```

## Original exploratory evaluation

Run from the repository root:

```sh
python3 frontend/ml/classifier.py
python3 -m unittest discover -s frontend/ml -p 'test_*.py'
```

Requires Node and Python with NumPy (`requirements.txt`). No AI provider or network
is used. SQLite is opened read-only. Only current, approved episodes whose labels
are all reviewed are eligible. Existing annotations are never modified.

The baseline is one logistic regression per label, with L2 regularization 0.1 and
a fixed decision threshold 0.5. Features come from `episodeFeatures`, using an
explicit numeric allowlist. Missing values use training-fold medians (zero when
the entire column is missing), with missingness indicators and training-fold
standardization. IDs, study day, narratives, AI proposals and labels are excluded
from inputs. Each participant is held out once; preprocessing and coefficients
are fitted only on the other participants. Constant training targets use constant
predictions, including zero for labels unseen in that fold. The comparison predicts
each label whenever its training prevalence is at least 50%. A second baseline
always predicts the single most frequent label in that training fold.

Results are written under ignored `.private/classifier/`:

- `report.json`: held-out macro/micro F1, exact match, per-label precision/recall,
  participant folds and training support gaps.
- `held-out-predictions.json`: predictions from models that did not see that participant.
- `model.json`: final model fitted on all eligible episodes, for subsequent inference.

All scores in the report concern held-out predictions, not the final fitted model.
The snapshot hash identifies the exact extracted training data. Re-running replaces
these artifacts. Use `--output PATH` to preserve a separate experiment.

For inference, supply a JSON array of `{ "id": "...", "features": {...} }` rows
with the numeric fields generated by `episodeFeatures`:

```sh
python3 frontend/ml/classifier.py --predict /path/to/feature-rows.json
```

This is retrospective episode tagging, using the completed episode, not forecasting.
Unassigned labels are assumed negative; review annotation completeness before
interpreting scores. Causal/context labels can be impossible to infer from these
measurements. Few participants and rare classes prevent reliable general conclusions.
The CLI intentionally refuses participant-held-out evaluation with fewer than two
known participants. Patient identities must be consistent across datasets.
No automatic approval or UI integration is performed.
