// True in the Android build (vite --mode android, see .env.android): there is no Node
// server, so API calls go to src/local-backend and data stays in the app's storage.
export const STANDALONE = import.meta.env?.VITE_STANDALONE === 'true';
