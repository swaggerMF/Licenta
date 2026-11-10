// Browser budgets cover the maximum configurable model time plus transport overhead.
export const DEFAULT_MODEL_TIMEOUT_MS = 180000;
export const MAX_MODEL_TIMEOUT_MS = 300000;
export const ANNOTATION_REQUEST_TIMEOUT_MS = MAX_MODEL_TIMEOUT_MS + 15000;
export const CLASSIFICATION_REQUEST_TIMEOUT_MS = 2 * MAX_MODEL_TIMEOUT_MS + 15000;
