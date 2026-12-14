/**
 * Browser configuration. Only the API address. Provider secrets (Gemini) never belong in the browser (see AGENTS.md).
 *
 * IMPORTANT: always reference each VITE_ variable by its full name (import.meta.env.VITE_NAME). Aliasing the whole environment
 * object makes Vite embed EVERY VITE_* variable from the developer's .env into the bundle, including stale secrets.
 */
export const config = {
  apiUrl: (import.meta.env.VITE_API_URL ?? `http://${typeof location === 'undefined' ? 'localhost' : location.hostname}:8787`).replace(/\/$/, ''),
} as const;
