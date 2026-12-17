import { type Config, loadConfig, quoteIdent } from "./config";
import { type Started, startServer } from "./server";
import { Store } from "./store";

export type { Config, Started };
export { loadConfig, quoteIdent, startServer, Store };

export type EmbeddedThreadsOptions = {
  databaseUrl: string;
  apiKey: string;
  schema?: string;
  port?: number;
};

/**
 * Start the embedded thread/memory/Phoenix Channels WS engine inside the BotOS server process.
 * Bound exclusively on `127.0.0.1` (ephemeral port by default) and reached by the server over
 * loopback and by browsers through `/api/intelligence/client`.
 */
export async function startEmbeddedThreads(
  options: EmbeddedThreadsOptions,
): Promise<Started> {
  return startServer({
    databaseUrl: options.databaseUrl,
    apiKey: options.apiKey,
    schema: options.schema ?? "intelligence_lite",
    host: "127.0.0.1",
    port: options.port ?? 0,
  });
}
