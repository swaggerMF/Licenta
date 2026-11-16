# Episode annotation dataset (schema 1.0)

Open a confirmed episode in the normal CareLink application, then open **Adnotează episodul**. This extends `GlycemicAnalysis` and does not replace classification/review. The REPLACE-BG laboratory integrates this workflow in **Episoade de adnotat**, below the glucose chart. Select an episode and click **Editează adnotarea**; patient `replace-bg-<PtID>` and collection `replace-bg` are assigned automatically. **Adnotări salvate și exporturi** accesses persistent snapshots even before loading a source file. Laboratory archives and exports are scoped to the Replace-BG collection.

Replace-BG detection reads the participant's full CGM series in a worker and lists episodes intersecting the selected study day, including episodes crossing midnight. Only the chosen episode and surrounding source days are sent to the local backend for validation and annotation. Original files remain unchanged. Context uses the detector's 240 minutes before and 180 minutes after; raw source rows and study-day coordinates are preserved. An internal 2000-01-01 origin is exclusively a computational coordinate, never a real measurement date; UI displays study days. Carbohydrates retain unknown source units and are not treated as grams. Only recorded normal/injected bolus components are normalized as instantaneous insulin; extended components and basal records are preserved separately as observations. No total daily insulin or validated IOB is inferred.

On this workstation the persistent database is `/home/vlad/licenta/frontend/.private/annotations/episodes.sqlite`, created on first annotation/archive access. It stores episodes, explanations, labels, original context, suggestions and revision history. Reloading the laboratory clears source file handles but not this database. Downloaded exports go to the browser's chosen download folder.

## Simple annotation editor

The editor opens in simple mode: enter an optional explanation, choose one or more labels, then click **Aprobă episodul**. Selecting a label adds it immediately; remove it with its adjacent remove button. Approval explicitly reviews all displayed labels and saves the current explanation in the same revision-checked request. No extra label-review checkbox is required. Draft saving remains available.

**Editor avansat** opens the existing editor with AI proposals, extracted facts, evidence, provenance and history. Switching modes preserves pending manual edits. Archive and export remain available below the simple form. Existing extracted facts are never silently approved: unreviewed facts or invalid quotes require the advanced editor. Changed contexts still require explicit acknowledgement before approval.

## AI proposal and review queue

The editor now supports local AI proposals without a written user account. Start the server with `GLYCEMIC_AI=ollama` and `GLYCEMIC_MODEL` set to the exact name of an installed local model. Existing loopback-only Ollama checks and timeout limits still apply.

1. Open the episodes you want to annotate once so their context is saved locally. The queue operates on saved snapshots, not every episode in imported source files.
2. Click **Arată episoadele de revizuit**, then **Pregătește până la 5 propuneri**. Requests run sequentially. Generation skips approved episodes, changed contexts and episodes with pending proposals. Stop prevents further requests after the current request finishes. A provider error stops the batch; already generated proposals remain saved.
3. Click **Revizuiește**. The proposal shows its own saved-context CGM graph, the original user account, editable AI justification and labels, and extracted quoted facts. Remove incorrect labels/facts or edit labels and descriptions.
4. Explicitly confirm the entire displayed candidate and select **Aprobă propunerea și salvează**, or reject it. Approval replaces draft labels/facts with the displayed candidate (the UI warns when labels already exist); prior versions remain in revision history. Rejection preserves existing annotations and the user account. Manual annotation remains available in an expandable section.

Up to three reviewed/current examples of the same episode type and time-axis kind are selected by a normalized distance over duration, glucose range/slope, missingness and recorded treatments. Self, identical contexts and overlapping windows for the same patient are excluded. Examples include reviewed labels, bounded user accounts and, where available, reviewed AI justifications. They are analogies, not evidence for the new episode. No minimum of 100 examples is enforced; zero eligible examples is shown explicitly.

The prompt requires a separate rationale and preserves uncertainty. Without a user account, runtime validation restricts labels to uncertainty and selected observable patterns; it rejects reported facts with invented quotes and evidence references outside the target context. This does not prove every generated sentence correct: human review is required.

Approval uses a revision-checked transaction, rejects changed narratives/contexts and already approved episodes, and cannot silently confirm an old proposal. Stored suggestions remain unchanged; decisions are appended in `suggestion_reviews`. Edited AI text is stored in `ai_justification`, with its original text, suggestion ID, edit flag and review metadata. It never becomes `user_explanation` or `original_user_explanation`. Manual changes invalidate the AI justification's reviewed flag. Full provenance is included in `episodes.jsonl`; only approved/current episode labels enter `annotations.csv`.

Before using proposals at scale, evaluate them on independently reviewed episodes with those patients excluded from the example pool. Retrieval supports `excludePatients` for evaluation; ordinary interactive retrieval is not a held-out evaluation. Unit/integration tests use synthetic records and a fake local provider, and do not measure real-model annotation quality. No fine-tuning is performed.

## Hypoglycemia overcorrection hypothesis

Taxonomy 1.3 adds `SUSPECTED_HYPO_OVERCORRECTION_HYPER` in `OTHER_CONTEXT`, displayed as **Hiper cu posibilă supracorectare a unui hipo** in both editors. It records a reviewed hypothesis that a high-glucose episode followed overcorrection of an earlier low. AI proposals with a narrative can use it when chronology and a reported correction support the hypothesis. A rise alone is not proof of carbohydrate intake or overcorrection. No treatment recommendation is attached to this label.

## Residual insulin hypothesis

Taxonomy 1.2 adds `SUSPECTED_RESIDUAL_INSULIN_HYPO` in `INSULIN_CONTEXT`, displayed as **Hipo cu posibil efect rezidual al insulinei** in both editors. This is a retrospective hypothesis about continuing insulin contribution, including a possible renewed downward tendency after temporary recovery. It does not establish excess basal insulin, measured insulin on board, or a treatment recommendation. Manual review remains required. AI proposals with a narrative may use the label when insulin context and the trajectory support the hypothesis; curve-only proposals continue to prioritize observable patterns. Existing annotations keep their codes and history.

## Curve classification without treatment logs

Annotation prompt v5 prioritizes the target glucose pattern independently of its cause. The compact context now includes detector onset/recovery flags, exact start/end/recovery CGM values, up to 12 original target-episode samples, and boundary evidence aliases. Context-window extrema and later excursions remain separate from the target's recovery. Missing or unrecorded recovery stays unknown; no samples are interpolated or invented.

Without a user narrative the model proposes one primary label. Transient patterns do not require carbohydrate or bolus records; missing treatment context alone is not a reason to label the glucose curve `INSUFFICIENT_DATA`. That label remains available for inadequate CGM or episode boundaries. Cause uncertainty can be stated in the rationale. Unrecorded meals or insulin may only be discussed as explicitly unconfirmed hypotheses, without invented timing or doses; reported facts still require exact user quotes. Outputs and stored facts remain subject to human review.

A read-only local check on participant 7, study day 18, the second saved episode returned `TRANSIENT_HYPER` with the recorded recovery at 178 mg/dL in about 9.6 seconds. This is one regression example, not a general accuracy measurement. Existing saved suggestions are unchanged; generate a new proposal to use v5.

## Proposal latency and evidence references

Starting with annotation prompt v4, the model uses a compact response: each label contains only its code and evidence aliases, plus one shared short rationale and optional quoted facts. Evidence aliases are enumerated in the per-request JSON schema and checked again against that exact target episode before expanding to original observation IDs. Unknown references still fail validation; they are never discarded or reassigned. The application restores category and unreviewed machine provenance before normal validation and storage. Existing stored proposals and export formats are unchanged.

Compact requests keep the model loaded for 30 minutes and use a 4096-token context, falling back to 8192 when the serialized prompt plus schema exceeds 9000 UTF-8 bytes. The existing 12000-byte request bound remains. Generation is capped at 512 tokens; truncated responses are rejected. These changes reduce generation and memory costs without changing the selected source observations. No background inference or automatic approval is introduced.

A synthetic local check with Qwen3:8b on this workstation returned valid proposals in 8.3 seconds including model reload, then 5.0 seconds with the model loaded. The immediately preceding v3 run on the same synthetic episode failed evidence validation after 17 seconds. These individual runs are latency checks, not a quality evaluation or guaranteed response time.

## Annotation is not training

The editor now presents three steps: describe known context, choose and explicitly review readable labels, then save a draft or approve the example. AI suggestions, extracted facts, provenance, evidence and archive/export tools remain available in expandable sections. The translated label names do not change stored taxonomy codes or export schemas.

For a first example:

1. Select an episode and open its annotation. Replace-BG supplies identity automatically; CareLink needs a stable patient pseudonym and collection.
2. Write only known context. With no participant account, an empty explanation is valid; choose “Nu cunosc contextul” or “Date insuficiente” instead of inferring a meal or missed bolus from a curve.
3. Add a label and review it explicitly. Extracted facts and AI suggestions are optional. Any added facts must also be reviewed.
4. Click “Aprobă și salvează episodul”. A draft is saved work, not an approved training example.
5. Open “Arhivă, export și stocare” to prepare and download the export.

There is no model-training command or training UI in this application. Opening an episode runs detection; requesting AI suggestions runs inference; approving an annotation records a reviewed example. None updates model weights.

For a future numeric classifier, join `features.csv` to approved labels in `annotations.csv` using `episode_id`, retaining multiple labels per episode. Keep patients disjoint across training, validation and test sets using `patient_id`, and keep overlapping snapshots together. With only one patient, a patient-disjoint evaluation is not possible. Decide the prediction target first: unknown context is not a known physiological cause, and reviewed hypotheses are not established causal truth. Do not treat drafts or `weak_labels.csv` as ground truth. Training and evaluation must be implemented as a separate pipeline; exported examples are its input, not a trained model.

## Local workflow

1. Set a pseudonymous patient identifier and a collection identifier (letters, numbers, `_`, `-`). Reuse the same patient across every collection for that person, and the same collection for reimports. Do not enter a person's name. Only these identifiers are remembered in browser storage.
2. Open the annotation snapshot. Enter the original explanation, select its language and save a draft. Manual labels work with AI disabled.
3. Optionally request local suggestions. Enable the existing provider using `GLYCEMIC_AI=ollama` and `GLYCEMIC_MODEL=<installed-model-name>` (for example a locally installed Qwen3 model). The existing endpoint/timeout configuration applies. Only a verified local Ollama model on an IP loopback endpoint is used; remote/cloud models and redirects are rejected. No automatic AI call occurs on open/save/export.
4. Add chosen suggestions to the editor. Edit/remove labels, descriptions, references and reported facts. Facts must quote an exact substring of the current explanation. Every suggestion starts unreviewed; original suggestion batches remain immutable in history.
5. Review each fact and annotation explicitly. `USER_CONFIRMED` is only available for explicitly reviewed user-reported information; it never establishes medical causation. Approve the episode separately. Changing the explanation resets fact/annotation review in the editor. After explicitly reviewing them again, approval saves the current explanation and reviewed annotations in one transaction; a separate draft save is not required. Approval blockers are listed next to the button. Draft saves still reset reviews when the explanation has changed. The first saved nonempty explanation is preserved independently; subsequent edits also remain in revision history.
6. Reload and reopen with the same pseudonyms, or open a stored snapshot through **Episoade salvate**. Archived snapshots are clearly marked and preserve their own observations, not the current chart's context.

## SQLite persistence

Requires the `sqlite3` executable (already available in this workspace); Node 20 is supported without a native Node addon. SQLite is initialized lazily under `frontend/.private/annotations/episodes.sqlite`. Its directory is mode 0700, database 0600. SQLite operations use stdin, SQL literals are escaped, and statements/medical contents are never logged. No data is sent in command-line arguments. Existing API host/origin/session protections apply.

Tables:

- `episodes`: deterministic primary key, patient and collection pseudonyms, episode time range/type, revision, linkage status, complete versioned JSON snapshot.
- `revisions`: append-only document snapshots keyed by episode/revision, with save timestamps; foreign key cascade on deletion.
- `imports`: normalized observation hash/import identities associated with each snapshot, with first-seen timestamps; foreign key cascade.

Schema is identified by `PRAGMA user_version=1` and JSON `schema_version=1.0`; taxonomy and prompts have separate version strings. There is no preexisting annotation schema to migrate. Future incompatible versions require explicit migrations rather than reinterpreting stored snapshots.

Writes and revision checks are transactional (`BEGIN IMMEDIATE`). A stale client cannot overwrite a newer revision or a context-change flag. SQLite uses secure deletion; exports/backups remain the user's responsibility. Deleting a snapshot removes its observations, explanation, suggestions, all revisions and import links. Other snapshots are independent.

## Identity and boundary changes

The ID hashes patient/collection and the detector's normalized context plus policy. The original detector event ID is retained as metadata, not used as the storage key. Entry order and exact reimport do not create a new snapshot. A changed context, boundary, policy or observation creates a distinct immutable snapshot. A new overlapping snapshot in the same patient/collection flags both old and new records `needs_review`, with revision entries. No labels are copied. The user must inspect and explicitly acknowledge the changed context before approving the selected snapshot again. An extension entirely outside the context adds an import fingerprint but preserves the annotation ID.

Overlap checks are conservative temporal candidates, not proof that snapshots represent the same real episode. If a correction moves a range completely outside the old range, it remains a separate episode; it is never silently relinked. A change of pseudonym intentionally creates a separate identity. Consistent pseudonym assignment is necessary for leakage prevention.

## Validation and information separation

`src/annotation-schema.js` centralizes taxonomy, JSON Schema for Ollama and runtime validation. Unknown labels/categories, malformed structures, unsupported observation IDs, invalid quoted facts and AI self-confirmation are rejected. The model cannot rewrite the stored explanation. Recorded facts are in `context.observations`; reported facts have `USER_REPORTED` provenance and exact explanation quotes; inferred annotations and causal status are separate. Allowed causal statuses never include confirmed medical causation. Deterministic patterns come from the existing rule engine, not model output. No new causal rule is inferred from timing alone. Model prompts prohibit treatment or dosing recommendations.

## Exports

**Pregătește exportul pentru antrenare** creates local downloadable files, one button per artifact. Exports contain sensitive health information and include all stored snapshots:

- `episodes.jsonl`: full normalized observations/context, original and current explanations, facts, annotations, missing-data indicators, immutable suggestions, import IDs, review metadata and separate `training_labels`.
- `annotations.csv`: one row per reviewed label in a reviewed episode whose linkage is current. Machine-generated labels require explicit human review before inclusion.
- `weak_labels.csv`: unreviewed labels/suggestions and labels blocked by draft or changed context; never use as ground truth.
- `features.csv`: initial/min/max glucose, duration, slopes, observed time above 180/below 70, preceding recorded bolus/carbohydrate features, data availability, missing CGM interval percentage and review flags.
- `README-sensitive-data.txt`: definitions and patient-level split requirements.

Features are derived only from the saved context. Slopes and threshold time use valid adjacent samples at most 10 minutes apart. Threshold time interpolates linearly within those intervals; no extrapolation across gaps. Missing CGM percentage is unobserved interval duration / episode duration, not an assumed sampling count. Absent pump events produce null counts/sums (not zero delivery). Preceding treatment features use 240 minutes, with an additional 60-minute bolus count. Time since last record is only known within that window. Numerical features must not be interpreted as complete insulin delivery or a validated IOB estimate. Device-local timestamps have unknown timezone offsets.

Every file contains `patient_id`/`split_group` where relevant. Split patients before splitting windows, across every collection, and reconcile pseudonyms. Keep overlapping snapshots in the same split. Additional quality review, reviewed label coverage, adjudication, patient identity reconciliation, fixed preprocessing, leakage-safe splits and model evaluation are required before training. No model, vector database, embedding pipeline or retrieval implementation is included.

## Implementation boundaries

The API accepts up to 100,000 entries per episode-open request under the existing 20 MB request limit. Exports are assembled in memory; the current storage transport caps one response at 128 MiB. A future large corpus will need streaming/pagination rather than increasing these limits. Source snapshots preserve normalized observations, not raw CSV files.

Tests were intentionally not added or executed for this task at the user's request.

## Development server refresh

`npm run dev` runs the backend with Node's `--watch` flag. Restart the existing dev command once after upgrading from a version without watch mode. Replace-BG uses `/api/annotations/open-replace-bg`; a stale backend produces an explicit restart message instead of falling through to CareLink validation. Keep the laboratory tab open while restarting to preserve its in-memory file handles.
