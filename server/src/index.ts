/**
 * Supabots server entrypoint.
 *
 * Thin launcher delegating all composition-root wiring, module lifecycle,
 * and fail-closed startup validation to `server/src/bootstrap.ts`.
 */
import { bootServer } from "./bootstrap";

await bootServer();
