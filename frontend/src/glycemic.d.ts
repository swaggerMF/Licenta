export interface GlycemicEvent {
  event_id: string; patient_or_dataset_id: string; type: 'HYPO' | 'HYPER';
  start_at: string; end_at: string; recovery_at: string | null;
  timezone: 'device-local-unknown'; glucose_unit: 'mg/dL';
  min_glucose: number; max_glucose: number; peak_or_nadir_at: string;
  duration_minutes: number; level: 1 | 2; status: 'CONFIRMED_BY_RULE' | 'CANDIDATE';
  source_ids: string[];
  data_quality: { onset_observed: boolean; recovery_observed: boolean; end_reason: string; timezone_known: false };
}
export interface Observation { id: string; kind: 'cgm' | 'recorded_carbs' | 'delivered_bolus'; at: string; value: number | null; unit: string; statement?: string }
export interface ContextClassification {
  event_id: string; model_id: string; prompt_version: string; taxonomy_version: string;
  labels: string[]; evidence: { observation_id: string; statement: string }[];
  possible_explanations: { code: string; statement: string; status: 'UNCONFIRMED'; evidence: { observation_id: string; statement: string }[]; missing_evidence: string[] }[];
  limitations: string[]; review_required: true; abstention_reason: string | null;
}
export interface EventContext {
  event_id: string; event: GlycemicEvent;
  window: { start_at: string; end_at: string };
  observations: Observation[]; glucose_points: Observation[]; isig_points: null;
  trajectory: { pre_event_mg_dl_per_minute: number | null; in_event_mg_dl_per_minute: number | null };
  data_availability: Record<string, boolean>; missing_fields: string[];
  unknown_intervals: { start_at: string; end_at: string; reason: string }[];
}
export interface ParsedEntry { date: string; time: string; bg: number | null; event?: string; kind?: string; carbs?: number; units?: number; description?: string }
export interface DetectionPolicy { low: number; low2: number; high: number; high2: number; minimumMinutes: number; maxGapMinutes: number; beforeMinutes: number; afterMinutes: number }
export const TAXONOMY: readonly string[];
export const POLICY: Readonly<DetectionPolicy>;
export function localTime(at: number): string;
export function normalizedObservations(entries: ParsedEntry[]): Observation[];
export function detectGlycemicEvents(entries: ParsedEntry[], options?: Partial<DetectionPolicy>): { events: GlycemicEvent[]; candidates: GlycemicEvent[]; crossings: { source_id: string; at: string; type: 'HYPO' | 'HYPER'; onset_observed: boolean }[]; policy: DetectionPolicy };
export function eventDays(event: GlycemicEvent): string[];
export function observationStatement(observation: Observation): string;
export function extractEventContext(entries: ParsedEntry[], event: GlycemicEvent, options?: Partial<DetectionPolicy>): EventContext;
export function deterministicLabels(context: EventContext): string[];
