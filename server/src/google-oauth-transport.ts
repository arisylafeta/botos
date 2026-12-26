/**
 * Backwards-compatible facade for Google Gemini native OAuth request/response translation.
 * Canonical modules live under `server/src/providers/google-{oauth,stream}.ts`.
 */
export { googleRequest } from "./providers/google-oauth";
export { googleResponse } from "./providers/google-stream";
