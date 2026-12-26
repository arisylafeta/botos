# Desktop install: the flow and why it is built this way

This page is for the people and agents who change the desktop app's setup. It describes what
happens from the first click to an open OpenBot, which part owns each step, and the decisions
behind the design. The code comments named here hold the details; this page is the map.

## What the desktop app is

The desktop app installs and runs SupaBots locally on one computer (using the embedded thread engine
and Pi runtime inside the SupaBots container) or connects directly to any self-hosted SupaBots
server URL over HTTPS with zero external cloud account or license requirement.

Installers are published for Apple silicon and Intel Macs and for Windows x64. On an Intel Mac the
app cannot install Podman, because Podman publishes its Mac installer for Apple silicon only, so
that person needs Docker Desktop or Podman Desktop first (`install::podman_download`). Windows on
ARM cannot run WSL 2 inside a virtual machine on Apple silicon, so test Windows builds on an x64
machine.

## On this computer, or connected to an OpenBot

At setup, and later from Settings, a person chooses where OpenBot runs. **On this computer** is
everything the rest of this page describes. **Connect to an OpenBot** takes one address, such as
`https://openbot.example.com`, and shows that OpenBot in the app's window. Nothing is installed or
started on the computer, and no account, license or model key is asked for. The choice is kept in
`connection.json` in the app's configuration folder (`connected/choice.rs`), and switching back
leaves a local installation, its folder and its data exactly as they were.

The person signs in to that OpenBot in their own browser: OAuth 2.1 authorization code with PKCE
and a redirect to `http://127.0.0.1:<port>/callback` (`connected/sign_in.rs`). The refresh token is
kept in the operating system's credential store (Keychain, Credential Manager or the Secret
Service) and the access token only in memory; neither is written to a file or a log, and the page
never holds one. The window loads the app from a relay on `127.0.0.1` (`connected/relay.rs`), which
passes each request on to the one address the person typed and refreshes the token before it ends.
The access token and the organisation the person picked are added only to requests for OpenBot's
API (`/api/...` and `/.well-known/...`); the app's pages and files, and anything else the same host
name serves, such as another service's socket, are passed on without them. The relay answers only its own `127.0.0.1:<port>`, only to the
window (a secret made for each run, carried in a cookie the relay sets), and never follows a
redirect to another host.

What is about OpenBot on this computer is not there while the app is connected:

| On this computer | Connected to an OpenBot |
|---|---|
| Start, Stop and Restart, the Status window, and their tray and menu items | Not shown. The tray and menu have Show Window, Open Log Folder, Sign Out and Quit. |
| Installing and updating OpenBot's services (downloads, the engine, the upgrade at Start) | Never run. The app still updates itself. |
| The local Intelligence, the account sign-in and the 30-day license | Not asked for. The OpenBot it connects to has its own. |
| Model keys and model sign-ins kept on this computer | Not shown. That OpenBot's admin sets its models. |
| Settings, Computer: services, memory and the engine | One Connection section: the address, Sign out, and using OpenBot on this computer. The app's version, updates and log folder stay. |
| Local folder access for Bots, and this computer as a Bot's computer | Not started. Bots use the computers that OpenBot gives them. |
| The connection watcher and Learning's model on this computer | Not started. |
| Quit stopping everything | Quit closes the app. Nothing on the computer runs because of it. |

Dictation, notifications, zoom, the window's place, the theme, `openbot://` links and outside
links opening in the browser work the same either way. An OpenBot running on this computer when
the person connects to another is stopped first, as Stop stops it.

## The flow

The desktop setup flow installs or connects to a self-hosted SupaBots stack in three stages
(**Install → AI → Start**):

1. **Install.** Ensures a local container engine (Docker or Podman) is available, writes the local
   deployment configuration under `~/OpenBot`, and pulls the self-hosted SupaBots images.
2. **AI.** Lets the user pick an LLM provider and enter their provider key (or connect directly to
   an existing self-hosted SupaBots server URL via OAuth PKCE).
3. **Start.** Starts the local Postgres + SupaBots containers and opens the web app once `/health`
   answers.

A return visit with a recorded local stack goes straight to Start.

## Usage data

Optional anonymous diagnostics can be disabled via **Settings > General > Privacy > Share usage
data** or by launching with `COPILOTKIT_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`. No user content
or credentials are sent, and no external cloud account sign-in is required.

## Who owns what

| Owner | Owns |
|---|---|
| Window (`desktop/src`) | Screens, order, what the person reads. Holds no credentials. |
| Native side (`desktop/src-tauri`) | Engine install, deployment layout, images, Compose, host processes, secrets, Stop and Quit. |

## Decisions and the reasons for them

- **Install before sign-in, sign-in before the engine.** Downloading software needs no account, and
  it is the slow part. Starting it on the first click means the person signs in while it runs. The
  sign-in waits for nothing: someone who leaves while Podman installs has still signed in.
- **No password prompt without an explanation first, and no click before one.** On macOS, Podman's
  package needs an administrator, so macOS asks for the person's password. Install downloads the
  package, says "Your Mac will ask for your password so OpenBot can install what it needs to run.",
  leaves it a moment to be read (`install::BEFORE_PROMPT`), and raises the prompt by itself. An
  install step informs the person and moves forward. The prompt says why in OpenBot's words
  (`do shell script ... with prompt`). Closing it without a password is said plainly, with Try
  again, and Install asks again by itself after a short wait (`install::GoAhead`,
  `ASK_AGAIN_AFTER`). Windows installs Podman for the person's own account with no prompt. When
  WSL is missing, the Windows blocker says what Windows will ask and starts the change by itself;
  a declined administrator prompt is asked again the same way. The restart after it is the one
  step that waits for the person's click: OpenBot never restarts the computer on its own, because
  the person may have unsaved work open.
- **License work after acceptance.** Intelligence setup waits for the evaluation agreement, and
  uses the version of the terms the person accepted.
- **One engine for both.** OpenBot and Intelligence share one container engine. The app uses, in
  order: a Docker that answers; on macOS and Windows a stopped Docker Desktop that has run before,
  which it opens; otherwise Podman, which it installs and runs as a rootful machine, because k3d
  needs a rootful engine. The choice is saved with the installation, and later runs use only that
  engine (`src-tauri/src/install.rs`, `acquire.rs`).
- **The person's own Podman machine is left as it is.** A machine made with `podman machine init`
  is rootless, which local Intelligence can't run on, and on Windows any machine but OpenBot's lacks
  the networking OpenBot's containers need to reach Intelligence (user-mode networking and the
  host-gateway setting). So OpenBot passes such a machine over and makes and uses its own rootful
  machine, `openbot`, as on a computer with none (`engine::passed_over_machine`). On Windows it runs
  beside the person's, which keeps running untouched. While `openbot` starts, the app holds the name
  of Docker's default pipe, `\\.\pipe\docker_engine`, which Podman otherwise gives to the first
  machine that starts, so `openbot` gets only its own pipe (`acquire::DOCKER_PIPE`). On a Mac, where Podman runs one machine at a
  time, a rootless machine of the person's is the only kind passed over: the window says OpenBot
  needs its own and offers to pause theirs while OpenBot runs, and nothing is paused until they
  choose **Pause my Podman**. Quit then stops `openbot` and starts theirs again with the containers
  that were running in it (`src-tauri/src/own_machine.rs`). A rootful machine on a Mac, and Docker,
  are used as before. The person's default Podman connection is never changed.
- **An engine too old to run OpenBot is updated for the person.** At setup and at every Start,
  before Compose reads the project, the app reads the engine's version and its Compose version and
  compares them with the minimums in `src-tauri/src/engine_versions.rs`: Compose 2.27.2 (the first
  with `config --environment`, which Start uses), Docker Engine 20.10 and, on macOS and Windows,
  Podman 6.1. A Podman that is too old gets OpenBot's own pinned installer run over it, and an old
  Compose gets OpenBot's own placed in front of it; machines and their data are kept. Every Podman
  machine running before the update, the person's own included, is running afterwards with its
  Docker API answering: on Windows each is stopped before the MSI and started after it, and any
  whose API does not answer is stopped and started, with the containers that were running in it
  (`install::update_podman`). The row says why: "The Podman on this computer is too old for
  OpenBot, so OpenBot is updating it." Nothing is called updated until the engine answers. At every
  check on macOS and Windows, a Podman machine that answers `podman` (over SSH) while its Docker API,
  the pipe or socket Compose uses, does not is stopped and started once ("Restarting the software
  OpenBot runs on."), and one that still does not answer is a failure with Try again
  (`engine_versions::ensure`, `acquire::engine_answers`). The machine is the one OpenBot reaches,
  through Podman's default connection when detection found it there (`acquire::machine_reached`). A
  relaunch does the same before the back end is asked (`wake_engine`), whose own check says only
  that Docker is unavailable, and Stop and Quit do it once before both their stops (`compose
  down` and the back end's `local stop`). The install's `engine` row is said done only after this
  check, so the back end's setup, which starts on it, never runs against an engine about to be
  updated. While a row says the engine is updating, the account's license check is not asked; one
  refused before that waits for the engine instead of asking again. A Docker
  Desktop that is too old (4.31 and earlier) is updated to Docker's newest release with Docker's
  own installer command line, after its checksum and Docker's signature are checked
  (`src-tauri/src/docker_desktop_update.rs`). The containers running before Docker Desktop is quit
  are started again once it answers. Docker's terms are never accepted for the person. Only
  what cannot be updated (a Docker that is not Docker Desktop, an old Podman on an Intel Mac, a
  macOS or Windows too old for the newest Docker Desktop) is one plain step. Linux is left as it is.
  `cargo run --example engine_update_check` shows what the app would do on a machine without
  changing anything.
- **Everything fetched is pinned.** Engine installers, Compose, the CLI and Node are pinned by
  digest. A mismatch is refused, never run. Docker Desktop's update is the exception, because only
  Docker's newest release is offered: it is checked against its build's published checksum and
  Docker's code signature instead.
- **A small installer, a downloaded deployment.** The installer is the app and the bundled CLI.
  The deployment is `docker-compose.yml`, out of the release's source tarball at a tag, laid out
  under the installation folder; everything else, server, app, computer and tenant package,
  runs from the images that release's `container-images.json` names by digest
  (`src-tauri/src/deployment.rs`). Nothing runs on the host: the person's own browser runs on the
  one computer and is shown in the OpenBot window, as hosted OpenBot shows it.
  A new deployment takes the latest release, or the app's own release when the app is newer
  (`src-tauri/src/deployment_release.rs`). An existing one keeps its version through Install
  and Repair; the first Start after the app updates itself upgrades it to the app's own release
  (`src-tauri/src/upgrade.rs`, [desktop updates](desktop-updates.md)).
- **The app's own Compose project.** Every new installation runs as the Compose project
  `openbot-desktop`, not the folder's name. A source checkout called `openbot` would otherwise share
  containers and volumes with the app (`src-tauri/src/stack.rs`, `project`).
- **An upgrade keeps its data.** An installation an earlier app made ran as its folder's name
  (`openbot` for `~/OpenBot`), and Stop and Quit took its containers down. It keeps that project,
  and with it its database and its Bots' computers, when an earlier app finished installing in the
  folder and the project's database volume is still on the engine. If another folder is running
  that project right now, Install says so and decides nothing until it stops. Nothing is deleted.
- **Images download in parallel, with progress.** Four images download at once
  (`IMAGE_PULLS_AT_ONCE`). The screen shows what is downloading and how fast, so a slow network
  looks slow, not stuck.
- **A dropped download is tried again.** Release artifacts are fetched directly from GitHub
  Releases (`arisylafeta/supabots`). A download whose connection fails, goes 30
  seconds without a byte, or whose server answers 5xx or 429, is tried up to six times, waiting
  longer each time, about four minutes at worst (`deployment::get`). A 404 is reported at once.
  `install.rs` still checks the digest of whatever arrives.
- **Secrets stay out of `.env`.** `.env` holds settings a person can read. Model keys and service
  tokens go to an owner-only file on macOS and Linux and to DPAPI on Windows, and reach processes
  only as environment (`src-tauri/src/vault.rs`). A value never goes on a command line.
- **Open as soon as it answers.** An earlier design asked the Bot a test question before the
  handover. It was removed: the stack answering is the signal, and a failure inside OpenBot is
  shown there.
- **Changing the AI retries a refused Start.** If Start was refused because of the model, choosing
  another one runs Start again with it.
- **Failures in two registers.** Every failure has `said`, a sentence a person reads, and
  `detail`, the real output behind a disclosure (`src-tauri/src/problem.rs`). Raw engine output is
  never the headline.

## Stop, Quit and uninstall

- **Stop** stops OpenBot first, then the local Intelligence stack that OpenBot created. A stack
  OpenBot did not create is left alone.
- **Quit** runs the same order with time limits: host processes, Compose down, then Intelligence,
  with up to 120 seconds for the CLI. The screen reports each part, and a part that did not stop
  always gets its row (`exit_cleanup_reporting` in `src-tauri/src/main.rs`).
- **Windows install and uninstall** first stop every process running from the installation's own
  `cli-bundle`. The CLI's background sign-in service keeps `node.exe` open, and Windows cannot
  replace or delete an open file. No other `node.exe` is touched (`src-tauri/windows/hooks.nsh`).

## Where things are on disk

| Path | What |
|---|---|
| `~/OpenBot/` | The installation: deployment, `.env` settings, `.openbot-*` records |
| `~/OpenBot/.openbot-project.json` | The Compose project this installation runs as |
| `~/OpenBot/.env` | Settings only. A person's own `COMPOSIO_API_KEY` goes here and always wins |
| Protected store (see `vault.rs`) | Model keys, service tokens and a provisioned Composio key |
| `%LOCALAPPDATA%\OpenBot` (Windows) | Recorder host files, and the browser profile earlier versions kept in `local-computer` |

## Apps through Composio

A person's own Composio key (`COMPOSIO_API_KEY`), in `.env` or the environment, is passed to the
server at Start and is never moved or rewritten (`src-tauri/src/composio.rs`). No hosted
provisioning account is required; users may also connect MCP servers directly in Settings.

## Builds

An installer bundles the Intelligence CLI chosen in `desktop/intelligence-cli.json` and a Node
runtime pinned by version and SHA-256. Internal builds and release candidates also pin the
deployment and its images to the exact commit they were built from, and Start moves an
installation on another release to that pin, as it does for a stable app's own release
(`src-tauri/src/upgrade.rs`). See [Releasing](releasing.md#internal-builds) and
[Desktop updates](desktop-updates.md#the-upgrade).

## Where to start in the code

| Area | Files |
|---|---|
| Screens and order | `desktop/src/App.tsx`, `Welcome.tsx`, `CopilotKitAccount.tsx`, `ProviderPicker.tsx`, `LocalIntelligence.tsx` |
| CLI calls from the window | `desktop/src/localEvalCli.ts` |
| CLI process boundary | `desktop/src-tauri/src/local_eval.rs`, `local_eval_state.rs` |
| Engine | `desktop/src-tauri/src/install.rs`, `acquire.rs`, `docker_desktop.rs`, `engine.rs` |
| Deployment and release | `desktop/src-tauri/src/deployment.rs`, `deployment_release.rs`, `preparation.rs` |
| Compose and processes | `desktop/src-tauri/src/stack.rs` |
| Downloads | `desktop/src-tauri/src/early_downloads.rs`, `early_images.rs`, `pull_metrics.rs`, `desktop/src/SetupProgress.tsx` |
| Secrets | `desktop/src-tauri/src/vault.rs`, `saved_intent.rs` |
| Windows installer hooks | `desktop/src-tauri/windows/hooks.nsh` |

## Testing a change

- `desktop/src/App.test.tsx` covers the flow screen by screen. Run `bun test src` in `desktop`.
- Rust: in `desktop/src-tauri`, run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`
  and `cargo test --locked --lib --bins`.
- To test a real first run, remove the `openbot-desktop` containers/volumes and `~/OpenBot`
  so the app starts fresh instead of resuming an existing local install.
