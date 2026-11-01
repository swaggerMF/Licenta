# Retrospective glycemic context integration

## Inventory and architecture

The existing application is React/Vite + a loopback Node HTTP server. `main.cpp` parses Sensor rows into date/time/bg/event; `frontend/server/parser.mjs` compiles and invokes it. `frontend/src/analytics.js::parseTreatments` already parses delivered bolus amounts and recorded carbohydrates from Pump headers. Browser data utilities normalize/merge imports. The old `episodes` helper counted every excursion, including single readings. No LLM provider, structured context, or prediction/review store existed.

The new pipeline reuses these parsed entries. No CSV parser or second backend was introduced. Detection/context run in shared JavaScript because the existing domain analysis and UI run there; the C++ parser is unchanged. Type contracts are in `frontend/src/glycemic.d.ts` (documentation contracts, not a migrated TypeScript build).

Files added:
- `frontend/src/glycemic.js`, `.d.ts`, `.test.js`: normalized observations, deterministic detector/context, taxonomy, contracts and synthetic boundary tests.
- `frontend/server/glycemic-ai.mjs`, `.test.mjs`: provider interface, rules/mock/Ollama, output schema and semantic validator, cache, separate reviews.
- `frontend/src/GlycemicAnalysis.jsx`: context inspection, local inference, accepted/corrected/rejected reviews.
- `frontend/server/glycemic-ui.test.mjs`: synthetic browser/API integration including mobile overflow check; `glycemic-evaluation.test.mjs` validates evaluation safeguards/metrics.
- `frontend/test-fixtures/glycemic-demo.mjs`: synthetic fixture only.
- `frontend/scripts/glycemic.mjs`, `evaluate-glycemic.mjs`: export/demo and held-out evaluation tooling.

Files changed: `frontend/server/index.mjs` adds authenticated same-origin classify/review routes; `Insights.jsx` uses sustained episodes and removes the unvalidated linear IOB estimate from this view; `Chart.jsx` highlights confirmed intervals; `carelink-api.js` permits a longer inference timeout; `styles.css` reuses existing plain CSS styling; `package.json` adds the demo command. `.gitignore` now protects predictions/reviews and includes this document; its prior self-ignore was removed so these privacy rules can be tracked.

## Run

From `frontend` with existing dependencies, Node 20+ and g++ (C++20):

```sh
npm run glycemic:demo
# Writes ../glycemic-output/{events,contexts,classifications,days}.json and cache/
node scripts/glycemic.mjs --demo --provider rules --out /tmp/glycemic-rules
node scripts/glycemic.mjs --csv /path/to/private.csv --provider rules --out /path/to/private-output
npm test
npx vite build
```

The demo uses the deterministic mock, never a network provider. Its result is one HYPER, level 2, 12:00–13:00 on 2026-07-24, min 200/max 265 mg/dL, 60 minutes, with `POST_RECORDED_CARBS_HYPER` and `INSUFFICIENT_DATA`. Recorded 60 g carbs and 6 U delivery are synthetic. The latter label remains because pump coverage is unknown even when CGM coverage is complete.

For local AI, install/run Ollama separately and select an already installed instruction model that fits available memory. No model is downloaded automatically and no model name is hardcoded. Run the Ollama daemon with cloud disabled, e.g. `OLLAMA_NO_CLOUD=1 ollama serve`, and keep it loopback-only. The adapter uses Ollama's documented `/api/chat` structured format: https://docs.ollama.com/api/chat .

```sh
GLYCEMIC_AI=ollama GLYCEMIC_MODEL='your-installed-local-model:tag' npm run server
# In another terminal, run the UI without the existing private-CSV predev export:
npx vite
# Or use the existing npm run dev workflow, whose predev exports local in.csv.

GLYCEMIC_MODEL='your-installed-local-model:tag' node scripts/glycemic.mjs --demo --provider ollama --out /tmp/glycemic-local
```

`GLYCEMIC_OLLAMA_URL` defaults to `http://127.0.0.1:11434`; only numeric loopback HTTP addresses without credentials/path/query are accepted. Redirects are rejected. `GLYCEMIC_TIMEOUT_MS` controls each inference attempt (default 60,000 ms, allowed 1,000–60,000 ms); the browser permits two attempts plus discovery. Installed-model discovery precedes context submission; explicitly remote/cloud models are rejected. The application must trust that the local daemon is configured for local inference. There is no cloud adapter. With `GLYCEMIC_AI` unset, inference is disabled and rule-based results and review still work.

Open a day, expand Hiper/Hipo, select an episode and click the local analysis button. Inference does not run on import or day selection. Evidence is exact timestamped source text. The review form stores append-only records separately from predictions, including the original prediction snapshot. For corrections, select replacement labels. Notes are local sensitive data.

## Detection and data assumptions

- Default thresholds: <70/<54 and >180/>250 mg/dL, strict comparisons. Reaching level 2 changes one event, never adds another.
- Confirm only when first-to-last observed out-of-range samples span >=15 minutes, with <=10 minutes between adjacent readings. Three five-minute samples span ten minutes and are only a candidate. No extrapolation of the final sample.
- A single recovery sample ends an episode. `end_at` is the final out-of-range sample; `recovery_at` is separate. Missing/null/conflicting duplicate readings, >10 minute gaps, and opposite excursions split episodes. No interpolation. Start/end censoring and end reason are explicit. This is a retrospective rule, not clinical level-3 classification.
- Crossings and candidates are exported separately; only confirmed episodes appear in the day list. One midnight-spanning ID is listed on both days. `POLICY` can be overridden through detector/context functions.
- Timestamps are CSV device-local wall times on a calculation axis, explicitly `device-local-unknown`, without a fabricated UTC offset. DST transitions cannot be disambiguated. mg/dL is the existing parser contract; mmol/L exports are not supported.
- The application stores one person's accumulated local history. `local-dataset` is its pseudonymous namespace; IDs combine type/onset. Multi-patient storage requires a separately persisted dataset namespace before deployment. Changing onset after additional earlier data changes identity.
- Provenance identifies normalized observation kind/time/value, not original CSV line numbers. Equal duplicates coalesce; conflicting CGM values become unknown. Existing upstream merge behavior may already have resolved duplicate exports.
- Context includes four hours before and three hours after the episode, retaining all observations, extremes, ordering and gap markers. Requests >200,000 serialized characters abstain rather than silently truncate. Simple slopes are null across gaps/missing values and are descriptive only.
- Only parsed numeric glucose, delivered bolus and recorded carb data enter the model. Names, metadata, arbitrary event strings and bolus descriptions are excluded. Missing values are null, never zero-filled.
- Existing parsers do not expose ISIG, full Bolus Wizard estimates or pump observation coverage. These are deliberately unavailable, not reconstructed. CGM continuity cannot establish pump coverage; `NO_RELEVANT_DOCUMENTED_EVENTS` is therefore not automatically assigned. Programmed basal and daily automated-insulin totals never supply delivery observations. No IOB is used in context.

## Output safety, persistence and reproducibility

`classify(context)` is provider-independent. Rules fix supported labels. The model selects multiple contextual interpretations into `possible_explanations`. Each has a code, an unconfirmed statement, its own exact source evidence, and explicit missing evidence. Supported options are carbohydrate-associated rise (hyper + preceding recorded carbs), insulin/carbohydrate timing mismatch (preceding recorded carbs and delivered bolus), bolus-associated low (hypo + preceding delivered bolus), and carbohydrate-associated recovery (hypo + carbs recorded during the episode + observed subsequent recovery). Each explanation must also cite an event CGM reading. Eligibility is checked against that explanation’s own citations, not just the overall dataset. The LLM chooses which supported options are plausible; templates determine the wording. No exercise, meal-time, basal or dose facts can be introduced. Free generated prose is intentionally disallowed: substring filters cannot reliably prevent invented facts or insulin advice. This MVP assesses constrained evidence selection, not unrestricted medical reasoning.

Prompt v3 sends each observation once as a compact tuple with a request-local integer provenance reference. Ollama selects at most eight overall references and up to four distinct explanation codes, each with one to eight references; the backend maps these to the original source IDs and exact statements. Thinking is disabled and output is bounded to 512 tokens. Context size is selected conservatively from UTF-8 byte length (4K–16K tokens); oversized input is rejected before inference rather than truncated. A context-specific selection JSON Schema is sent to Ollama; an independent runtime validator enforces exact keys, event/model/prompt/taxonomy identity, rule labels, mandatory limitations and conditional abstention, exact source ID/statement pairs, and hypothesis constraints. At least one event reading and supporting observations for association labels must be cited. Unknown keys, changed facts, advice, fabricated IDs and unsupported labels fail closed. Temperature/seed are zero. Connection, timeout, missing-model, resource, rejected-request and invalid-output failures have distinct safe diagnostic codes and UI messages. Only malformed inner JSON gets one retry; semantic failures are not retried. `abstention_reason` is non-null only for a successful model response with no selected plausible interpretation; explanations require null abstention. Disabled or unavailable AI returns rule results with null abstention, distinguished by service status. Failure is not interpreted as model abstention. Prompt v3 invalidates earlier cache keys; old review snapshots remain untouched.

`frontend/.private/glycemic/` stores SHA-256-keyed predictions (full context hash, model ID, prompt and taxonomy versions) and `reviews/`. Directories use 0700, files 0600; writes are atomic. Raw rejected model text is not stored; only non-sensitive diagnostic codes survive. Failure/disabled states retain rule predictions for review. Review records require an existing matching prediction. Successful cache reads are revalidated. A later successful retry can replace a failure at the same cache key; review snapshots preserve what was actually reviewed.

Model IDs/tags must be pinned operationally: changing weights under the same tag requires removing its local cache or using a new tag. Runtime/model nondeterminism is not eliminated by temperature zero. Cache provenance is reproducible input/output bookkeeping, not a guarantee of identical fresh inference. Data are local and unencrypted at rest; do not publish output directories. Existing static public/data.json is outside this feature and may contain private data.

## Thesis experiments and remaining work

No independently reviewed held-out subset was supplied, so there are no measured precision/recall/F1 or causal-accuracy claims. `evaluate-glycemic.mjs` can compare prediction files against an external reference with this shape:

```json
{"provenance":"independent-human-review","split":"held-out","events":[{"event_id":"episode-HYPER-2026-07-24T12:00:00","labels":["POST_RECORDED_CARBS_HYPER","INSUFFICIENT_DATA"],"abstention_appropriate":true}]}
```

These illustrative values are NOT independently reviewed truth. The evaluator requires explicit review/split metadata, rejects duplicates/missing predictions, reports per-label precision/recall/F1 (undefined denominators are null) and abstention agreement. Human work is still required to verify reference independence and patient separation. Run rules and local-model variants on the same held-out subset, compare evidence selection and hypotheses as well as labels, then conduct contextual-field ablations and repeated uncached runs. Evidence-grounding accuracy, invented-fact rate and stability need independent review; latency is recorded per successful uncached inference. This constrained MVP preserves the same deterministic labels across providers, so identical label scores alone do not establish LLM benefit.

Not implemented: ISIG/Bolus Wizard parser extensions, validated IOB, cloud providers, unrestricted summaries, automatic sensor-artifact judgments, sequential hyper/hypo context labels, a multi-patient namespace, a review-history browser, or a clinically validated reference cohort. The full taxonomy is available for human corrections; unsupported automatic labels are never emitted. AI is optional and unavailable states leave the timeline operational.

## Verification

Final validation: `npm test` passed 61 tests, zero failures; the Vite production build passed; the synthetic CLI produced one validated episode; `git diff --check` passed. Synthetic detector, parser, provider validation/cache/review, evaluation, API, browser and existing regression tests are exercised by `npm test`. The browser test supplies synthetic data through request interception, tests local mock inference and persisted correction, and checks dialog width on a 390px viewport. The installed local qwen3:8b model was exercised with synthetic inputs: the old full-JSON request timed out after 60 seconds, while compact evidence selection succeeded in about 11.3 seconds; a subsequent uncached HTTP request succeeded in 4.6 seconds and cache reuse was verified. Prompt v3 also returned two grounded explanations on the synthetic example in 20.1 seconds, with null abstention. Tests reject irrelevant-but-real evidence IDs, invented statements, dose advice, duplicate explanations, invalid missing-evidence text, and contradictory abstention. These are integration smoke tests, not clinical validity or model-quality measurements. The full suite also passes with GLYCEMIC_TEST_PORT=4173 to avoid interrupting the running UI on 5173.

The initial machine disk was full. Regenerable frontend `dist` and `.cache` were copied to `/tmp/licenta-build-backup-k5yznwlo` and removed from their old locations to unblock writes; source/private input were preserved. Build verification uses `/tmp/licenta-glycemic-build` to avoid filling the disk. Sandbox restrictions prevent localhost/Chromium tests, so those checks require the normal host environment.
