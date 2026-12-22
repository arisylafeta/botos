import { useId, useState } from "react";
import {
  normalizeRemoteServer,
  type RemoteServerResult,
  reachRemoteServer,
} from "./remoteServerUrl";
import { StatusLine } from "./SetupProgress";

/**
 * Connecting this app straight to a self-hosted BotOS server: its address, a check that something answers there, and
 * then the window opens that server's own web app, where the person signs in. Nothing is installed on this computer,
 * and no cloud relay is involved.
 *
 * Shown when the person picks "Connect to your BotOS server" on the first screen, and when a server chosen earlier (or
 * the build's `SUPABOTS_SERVER_URL`) didn't answer, with what went wrong under the field.
 */
export function RemoteServer({
  address: initial,
  problem: initialProblem,
  reach = reachRemoteServer,
  onOpen,
  onThisComputer,
}: {
  address: string;
  /** Why the last try didn't open the server, when it didn't. */
  problem: string | null;
  /** Checks the server answers; tests give their own. */
  reach?: (origin: string) => Promise<RemoteServerResult>;
  /** Keeps the server and sends the window there. */
  onOpen: (origin: string) => void;
  /** Back to BotOS on this computer. */
  onThisComputer: () => void;
}) {
  const id = useId();
  const [address, setAddress] = useState(initial);
  const [problem, setProblem] = useState(initialProblem);
  const [checking, setChecking] = useState(false);
  async function submit() {
    if (checking) return;
    const normalized = normalizeRemoteServer(address);
    if (!normalized.ok) {
      setProblem(normalized.reason);
      return;
    }
    setAddress(normalized.url);
    setProblem(null);
    setChecking(true);
    const answered = await reach(normalized.url);
    setChecking(false);
    if (!answered.ok) {
      setProblem(answered.reason);
      return;
    }
    onOpen(answered.url);
  }
  return (
    <main>
      <div className="sheet connection-sheet">
        <h1>Connect to your Supabots server</h1>
        <form
          className="connect-to-openbot"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="field">
            <label htmlFor={`${id}-address`}>Server address</label>
            <input
              id={`${id}-address`}
              type="text"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="https://bots.example.com"
              value={address}
              readOnly={checking}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `${id}-problem` : `${id}-next`}
              onChange={(event) => {
                setAddress(event.target.value);
                setProblem(null);
              }}
            />
            {problem && (
              <p
                id={`${id}-problem`}
                className="inline-error address-problem"
                role="alert"
              >
                {problem}
              </p>
            )}
          </div>
          <p id={`${id}-next`} className="footnote">
            You'll sign in on your server's own page, in this window. Nothing is
            installed on this computer. Use http:// only for a server on your
            own network, like http://192.168.1.20:3200.
          </p>
          <div className="row">
            <button type="submit" disabled={checking || !address.trim()}>
              Connect
            </button>
          </div>
          {checking && <StatusLine>Checking the address…</StatusLine>}
          <button
            type="button"
            className="text-link"
            disabled={checking}
            onClick={onThisComputer}
          >
            Use Supabots on this computer instead
          </button>
        </form>
      </div>
    </main>
  );
}
