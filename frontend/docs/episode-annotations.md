# Episode annotation dataset (schema 1.0)

Open a confirmed episode in the normal CareLink application, then open **Explicația și adnotarea episodului**. This extends `GlycemicAnalysis` and does not replace classification/review. The REPLACE-BG laboratory integrates this workflow in **Episoade de adnotat**, below the glucose chart. Select an episode and click **Editează adnotarea**; patient `replace-bg-<PtID>` and collection `replace-bg` are assigned automatically. **Adnotări salvate și exporturi** accesses persistent snapshots even before loading a source file. Laboratory archives and exports are scoped to the Replace-BG collection.

Replace-BG detection reads the participant's full CGM series in a worker and lists episodes intersecting the selected study day, including episodes crossing midnight. Only the chosen episode and surrounding source days are sent to the local backend for validation and annotation. Original files remain unchanged. Context uses the detector's 240 minutes before and 180 minutes after; raw source rows and study-day coordinates are preserved. An internal 2000-01-01 origin is exclusively a computational coordinate, never a real measurement date; UI displays study days. Carbohydrates retain unknown source units and are not treated as grams. Only recorded normal/injected bolus components are normalized as instantaneous insulin; extended components and basal records are preserved separately as observations. No total daily insulin or validated IOB is inferred.

On this workstation the persistent database is `/home/vlad/licenta/frontend/.private/annotations/episodes.sqlite`, created on first annotation/archive access. It stores episodes, explanations, labels, original context, suggestions and revision history. Reloading the laboratory clears source file handles but not this database. Downloaded exports go to the browser's chosen download folder.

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
