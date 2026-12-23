/**
 * Pure, human-readable summaries for shell commands shown in the chat working strip,
 * folded tool rail, and coding command cards.
 *
 * Strips leading shell boilerplate (`set -euo pipefail`, `export ...`, `cd /workspace/...`,
 * `nohup`, env prefixes, subshell wrappers), maps common developer commands to clear
 * present-participle (`running === true`) or past-tense (`running === false`) labels,
 * and redacts secrets or workspace container paths from any fallback detail.
 */

export type CommandSummary = {
  label: string;
  detail?: string;
};

const FALLBACK_DETAIL_MAX = 48;
const PATTERN_DETAIL_MAX = 36;
const MAX_UNWRAP_DEPTH = 16;
const MAX_RECURSION_DEPTH = 4;

const BOILERPLATE_COMMANDS = new Set([
  "set",
  "shopt",
  "export",
  "unset",
  "cd",
  "pushd",
  "popd",
  "source",
  ".",
  "umask",
  "true",
  ":",
]);

const SHELL_WRAPPERS = new Set(["bash", "sh", "zsh", "dash", "ash", "ksh"]);

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const GIT_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--super-prefix",
  "--exec-path",
]);

const GIT_CLONE_VALUE_FLAGS = new Set([
  "-b",
  "--branch",
  "-o",
  "--origin",
  "-u",
  "--upload-pack",
  "-j",
  "--jobs",
  "--depth",
  "--shallow-since",
  "--shallow-exclude",
  "--reference",
  "--reference-if-able",
  "--template",
  "--config",
  "-c",
  "--filter",
  "--separate-git-dir",
  "--server-option",
]);

const SSH_VALUE_FLAGS = new Set([
  "-B",
  "-b",
  "-c",
  "-D",
  "-E",
  "-e",
  "-F",
  "-I",
  "-i",
  "-J",
  "-L",
  "-l",
  "-m",
  "-O",
  "-o",
  "-P",
  "-p",
  "-Q",
  "-R",
  "-S",
  "-W",
  "-w",
]);

const DOCKER_GLOBAL_VALUE_FLAGS = new Set([
  "-H",
  "--host",
  "-c",
  "--context",
  "--config",
  "-l",
  "--log-level",
  "--tlscacert",
  "--tlscert",
  "--tlskey",
]);

const DOCKER_COMPOSE_VALUE_FLAGS = new Set([
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--env-file",
  "--profile",
  "--project-directory",
  "--progress",
  "--ansi",
]);

const DOCKER_EXEC_VALUE_FLAGS = new Set([
  "-u",
  "--user",
  "-w",
  "--workdir",
  "-e",
  "--env",
  "--env-file",
  "--detach-keys",
]);

const SEARCH_VALUE_FLAGS = new Set([
  "-f",
  "--file",
  "-g",
  "--glob",
  "--iglob",
  "-t",
  "--type",
  "-T",
  "--type-not",
  "-m",
  "--max-count",
  "-A",
  "-B",
  "-C",
  "--context",
  "--after-context",
  "--before-context",
  "-j",
  "--threads",
  "--max-depth",
  "--max-columns",
  "--color",
  "--include",
  "--exclude",
  "--exclude-dir",
  "--sort",
  "--sortr",
  "--type-add",
  "--ignore-file",
]);

const CURL_VALUE_FLAGS = new Set([
  "-X",
  "--request",
  "-H",
  "--header",
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "--json",
  "-o",
  "--output",
  "-u",
  "--user",
  "-A",
  "--user-agent",
  "-e",
  "--referer",
  "-b",
  "--cookie",
  "-c",
  "--cookie-jar",
  "-m",
  "--max-time",
  "--connect-timeout",
  "-F",
  "--form",
  "-T",
  "--upload-file",
  "-w",
  "--write-out",
  "-x",
  "--proxy",
  "--resolve",
  "--cacert",
  "--cert",
  "--key",
  "--retry",
  "--retry-delay",
]);

const WGET_VALUE_FLAGS = new Set([
  "-O",
  "--output-document",
  "-P",
  "--directory-prefix",
  "-U",
  "--user-agent",
  "-t",
  "--tries",
  "-T",
  "--timeout",
  "--header",
  "--post-data",
  "--post-file",
  "--user",
  "--password",
  "--http-user",
  "--http-password",
  "-o",
  "--output-file",
  "-a",
  "--append-output",
]);

const PM_VALUE_FLAGS = new Set([
  "--cwd",
  "-C",
  "--prefix",
  "--filter",
  "-F",
  "--workspace",
  "-w",
  "--config",
  "--env-file",
]);

const HEAD_TAIL_VALUE_FLAGS = new Set([
  "-n",
  "--lines",
  "-c",
  "--bytes",
  "-s",
  "--sleep-interval",
  "--pid",
]);

const DB_CLIENTS = new Set(["psql", "mysql", "sqlite3", "mongosh"]);

function tense(running: boolean, present: string, past: string): string {
  return running ? present : past;
}

function binaryName(token: string): string {
  const normalized = token.replace(/\\/g, "/");
  const base = normalized.split("/").filter(Boolean).at(-1) ?? token;
  return base.toLowerCase();
}

function fileBasename(rawPath: string): string | undefined {
  const cleaned = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned === "-") {
    return undefined;
  }
  const base = cleaned.split("/").filter(Boolean).at(-1);
  if (!base || base === "." || base === "..") return undefined;
  if (/^agent_[a-zA-Z0-9_-]{8,}$/.test(base)) return undefined;
  return base;
}

function truncateText(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Unwraps matching outer `(...)` or `{ ... }` group wrappers only when the opening
 * delimiter at index 0 closes at the final character.
 */
function unwrapOuterGroup(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length < 2) return null;
  const open = trimmed[0];
  const close = open === "(" ? ")" : open === "{" ? "}" : null;
  if (!close || trimmed[trimmed.length - 1] !== close) return null;
  // Don't unwrap `((...))` arithmetic or `{a,b}` brace expansion without spaces.
  if (open === "{" && !/^\{\s/.test(trimmed)) return null;

  let depth = 0;
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) {
        return null;
      }
    }
  }
  if (depth !== 0) return null;
  return trimmed.slice(1, -1).trim().replace(/;\s*$/, "").trim();
}

/**
 * Splits a shell script into top-level statements separated by `&&`, `||`, `;`, or `\n`,
 * respecting quotes, escapes, nested subshells, and `#` comments.
 */
function splitShellStatements(input: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let parenDepth = 0;
  let braceDepth = 0;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) statements.push(trimmed);
    current = "";
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    const next = input[i + 1] ?? "";

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }

    if (ch === "\\") {
      // Line continuation `\<newline>` joins lines.
      if (next === "\n") {
        i++;
        current += " ";
        continue;
      }
      current += ch;
      escaped = true;
      continue;
    }

    if (quote === '"') {
      current += ch;
      if (ch === '"') quote = null;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    // Comment outside quotes when preceded by start/whitespace/separator.
    if (
      ch === "#" &&
      (current.length === 0 || /\s$/.test(current)) &&
      parenDepth === 0 &&
      braceDepth === 0
    ) {
      while (i < input.length && input[i] !== "\n") i++;
      pushCurrent();
      continue;
    }

    if (ch === "(") {
      parenDepth++;
      current += ch;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth--;
      current += ch;
      continue;
    }
    if (ch === "{" && (current.length === 0 || /\s$/.test(current))) {
      braceDepth++;
      current += ch;
      continue;
    }
    if (ch === "}" && braceDepth > 0) {
      braceDepth--;
      current += ch;
      continue;
    }

    if (parenDepth === 0 && braceDepth === 0) {
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        pushCurrent();
        i++;
        continue;
      }
      if (ch === ";" || ch === "\n") {
        pushCurrent();
        continue;
      }
    }

    current += ch;
  }

  pushCurrent();
  return statements;
}

/**
 * Splits a single statement by top-level pipe `|` (not `||`), respecting quotes and nesting.
 */
function splitPipelineStages(statement: string): string[] {
  const stages: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let parenDepth = 0;

  for (let i = 0; i < statement.length; i++) {
    const ch = statement[i] ?? "";
    const next = statement[i + 1] ?? "";

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote === '"') {
      current += ch;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      current += ch;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth--;
      current += ch;
      continue;
    }

    if (parenDepth === 0 && ch === "|" && next !== "|") {
      // Handle `|&` bash shorthand too.
      const trimmed = current.trim();
      if (trimmed) stages.push(trimmed);
      current = "";
      if (next === "&") i++;
      continue;
    }

    current += ch;
  }

  const trimmed = current.trim();
  if (trimmed) stages.push(trimmed);
  return stages;
}

type TokenizedCommand = {
  words: string[];
  hasOutputRedirect: boolean;
};

/**
 * Tokenizes a simple shell command into unquoted words, stripping redirections
 * (`2>&1`, `>/dev/null`, `> file`, `>> file`, `< file`, `<<EOF`) and trailing `&`.
 */
function tokenizeSimpleCommand(command: string): TokenizedCommand {
  const rawTokens: { text: string; quoted: boolean }[] = [];
  let current = "";
  let currentQuoted = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const push = () => {
    if (current.length > 0 || currentQuoted) {
      rawTokens.push({ text: current, quoted: currentQuoted });
      current = "";
      currentQuoted = false;
    }
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      currentQuoted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    current += ch;
  }
  push();

  const words: string[] = [];
  let hasOutputRedirect = false;

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    if (!tok) continue;
    const { text, quoted } = tok;

    if (!quoted) {
      // Trailing background `&`
      if (text === "&" && i === rawTokens.length - 1) {
        continue;
      }
      // Standalone redirection operator followed by target word: `>`, `>>`, `<`, `<<`, `2>`, `&>`, `1>>`, `2>&1`
      if (/^(?:\d|&)?(?:>>?|<<?)(?:&\d+)?$/.test(text)) {
        if (text.includes(">")) hasOutputRedirect = true;
        // If no embedded target (`>&1` already has target), skip the next token (redirect target).
        if (!/&\d+$/.test(text)) {
          i++;
        }
        continue;
      }
      // Combined redirection + target in one token: `>/dev/null`, `2>/dev/null`, `&>/tmp/a`, `<<EOF`, `<in.txt`
      if (/^(?:\d|&)?(?:>>?|<<?).+/.test(text)) {
        if (text.includes(">")) hasOutputRedirect = true;
        continue;
      }
    }

    words.push(text);
  }

  return { words, hasOutputRedirect };
}

function isPureEnvAssignment(tokens: readonly string[]): boolean {
  return tokens.length > 0 && tokens.every((t) => ENV_ASSIGNMENT_RE.test(t));
}

function isBoilerplateStatement(statement: string): boolean {
  const { words } = tokenizeSimpleCommand(statement);
  if (words.length === 0) return true;
  if (isPureEnvAssignment(words)) return true;

  let idx = 0;
  while (idx < words.length && ENV_ASSIGNMENT_RE.test(words[idx] ?? "")) {
    idx++;
  }
  const first = words[idx];
  if (!first) return true;
  const bin = binaryName(first);
  return BOILERPLATE_COMMANDS.has(bin);
}

/**
 * Strips leading env assignments and prefix wrappers (`nohup`, `time`, `env`, `sudo`, `timeout`, etc.)
 * from a tokenized command.
 */
function stripCommandPrefixes(words: readonly string[]): string[] {
  let idx = 0;
  let guard = 0;

  while (idx < words.length && guard < MAX_UNWRAP_DEPTH) {
    guard++;
    const word = words[idx];
    if (!word) break;

    if (ENV_ASSIGNMENT_RE.test(word)) {
      idx++;
      continue;
    }

    const bin = binaryName(word);

    if (bin === "nohup" || bin === "exec" || bin === "caffeinate") {
      idx++;
      continue;
    }

    if (bin === "time") {
      idx++;
      while (idx < words.length && words[idx]?.startsWith("-")) {
        idx++;
      }
      continue;
    }

    if (bin === "command") {
      // Keep `command -v foo` intact (it checks if a command exists).
      const next = words[idx + 1];
      if (next && /^-.*[vV]/.test(next)) break;
      idx++;
      if (words[idx] === "-p") idx++;
      continue;
    }

    if (bin === "nice") {
      idx++;
      while (idx < words.length && words[idx]?.startsWith("-")) {
        const flag = words[idx] ?? "";
        idx++;
        if (flag === "-n" || flag === "--adjustment") idx++;
      }
      continue;
    }

    if (bin === "stdbuf") {
      idx++;
      while (idx < words.length && words[idx]?.startsWith("-")) {
        const flag = words[idx] ?? "";
        idx++;
        if (flag === "-i" || flag === "-o" || flag === "-e") idx++;
      }
      continue;
    }

    if (bin === "timeout") {
      idx++;
      while (idx < words.length && words[idx]?.startsWith("-")) {
        const flag = words[idx] ?? "";
        idx++;
        if (
          flag === "-s" ||
          flag === "-k" ||
          flag === "--signal" ||
          flag === "--kill-after"
        ) {
          idx++;
        }
      }
      // Skip duration positional argument (e.g. `30`, `60s`, `5m`).
      if (
        idx < words.length &&
        /^\d+(?:\.\d+)?[smhd]?$/.test(words[idx] ?? "")
      ) {
        idx++;
      }
      continue;
    }

    if (bin === "env") {
      idx++;
      while (idx < words.length) {
        const tok = words[idx] ?? "";
        if (tok === "--") {
          idx++;
          break;
        }
        if (
          tok === "-u" ||
          tok === "-C" ||
          tok === "--unset" ||
          tok === "--chdir"
        ) {
          idx += 2;
          continue;
        }
        if (tok.startsWith("-") || ENV_ASSIGNMENT_RE.test(tok)) {
          idx++;
          continue;
        }
        break;
      }
      continue;
    }

    if (bin === "sudo") {
      idx++;
      while (idx < words.length && words[idx]?.startsWith("-")) {
        const flag = words[idx] ?? "";
        idx++;
        if (
          flag === "-u" ||
          flag === "-g" ||
          flag === "-C" ||
          flag === "-p" ||
          flag === "-h" ||
          flag === "--user" ||
          flag === "--group"
        ) {
          idx++;
        }
      }
      continue;
    }

    if (bin === "xvfb-run") {
      idx++;
      while (idx < words.length && words[idx]?.startsWith("-")) {
        const flag = words[idx] ?? "";
        idx++;
        if (flag === "-s" || flag === "-f" || flag === "-n" || flag === "-w") {
          idx++;
        }
      }
      continue;
    }

    break;
  }

  return words.slice(idx);
}

/**
 * If a command is a shell invocation like `bash -lc "cd /app && bun test"`,
 * extracts the inner command string for further unwrapping.
 */
function extractShellDashC(words: readonly string[]): string | null {
  const first = words[0];
  if (!first) return null;
  if (!SHELL_WRAPPERS.has(binaryName(first))) return null;

  for (let i = 1; i < words.length; i++) {
    const tok = words[i] ?? "";
    if (tok === "--") return null;
    if (tok === "-o" || tok === "+o") {
      i++;
      continue;
    }
    if (tok === "-c" || /^-[a-zA-Z]*c$/.test(tok)) {
      const inner = words[i + 1];
      return inner?.trim() ? inner : null;
    }
    if (!tok.startsWith("-") && !tok.startsWith("+")) {
      return null;
    }
  }
  return null;
}

type PreparedCommand = {
  primaryText: string;
  words: string[];
  hasOutputRedirect: boolean;
};

/**
 * Step 1: Strips leading boilerplate (`set`, `export`, `cd`, subshells, env prefixes,
 * `nohup`, `bash -c`, etc.) and returns the primary command to classify.
 */
function preparePrimaryCommand(rawCommand: string): PreparedCommand {
  let current = rawCommand.trim();
  let guard = 0;

  while (guard < MAX_UNWRAP_DEPTH) {
    guard++;

    // Strip trailing single `&` background operator.
    if (/(?:^|[^&])&\s*$/.test(current)) {
      current = current.replace(/&\s*$/, "").trim();
    }

    // Unwrap outer `(...)` or `{ ...; }` subshells.
    const unwrappedGroup = unwrapOuterGroup(current);
    if (unwrappedGroup !== null) {
      current = unwrappedGroup;
      continue;
    }

    // Split chained statements and skip leading boilerplate (`set`, `export`, `cd`, etc.).
    const statements = splitShellStatements(current);
    if (statements.length === 0) {
      return { primaryText: "", words: [], hasOutputRedirect: false };
    }

    const firstReal =
      statements.find((stmt) => !isBoilerplateStatement(stmt)) ??
      statements[statements.length - 1] ??
      "";

    if (firstReal !== current) {
      current = firstReal;
      continue;
    }

    // Pick primary pipeline stage (first stage, unless stage 0 is `yes`).
    const stages = splitPipelineStages(current);
    let chosenStage = stages[0] ?? current;
    if (stages.length > 1) {
      const stage0Words = stripCommandPrefixes(
        tokenizeSimpleCommand(chosenStage).words,
      );
      if (stage0Words[0] && binaryName(stage0Words[0]) === "yes") {
        chosenStage = stages[1] ?? chosenStage;
      }
    }

    const tokenized = tokenizeSimpleCommand(chosenStage);
    const words = stripCommandPrefixes(tokenized.words);

    // Unwrap `bash -c "..."` / `sh -lc '...'`.
    const dashC = extractShellDashC(words);
    if (dashC !== null) {
      current = dashC;
      continue;
    }

    // Reconstruct clean primary text from stripped words when prefixes were removed.
    const primaryText =
      words.length !== tokenized.words.length ? words.join(" ") : chosenStage;

    return {
      primaryText,
      words,
      hasOutputRedirect: tokenized.hasOutputRedirect,
    };
  }

  const fallbackTokenized = tokenizeSimpleCommand(current);
  const fallbackWords = stripCommandPrefixes(fallbackTokenized.words);
  return {
    primaryText: fallbackWords.join(" "),
    words: fallbackWords,
    hasOutputRedirect: fallbackTokenized.hasOutputRedirect,
  };
}

function extractRepoName(rawUrl: string): string | undefined {
  let pathPart = rawUrl.trim();
  if (!pathPart) return undefined;

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathPart)) {
    try {
      pathPart = new URL(pathPart).pathname;
    } catch {
      pathPart = pathPart.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+/, "");
    }
  } else if (pathPart.includes(":")) {
    // SCP-like SSH git URL: `git@github.com:org/repo.git`
    pathPart = pathPart.slice(pathPart.indexOf(":") + 1);
  }

  const cleaned = pathPart
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const name = cleaned.split("/").filter(Boolean).at(-1);
  if (!name || name === "." || name === "..") return undefined;
  return name;
}

function extractHostname(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (
      /^(?:localhost|(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,})(?::\d+)?(?:[/?#].*)?$/.test(
        candidate,
      )
    ) {
      candidate = `https://${candidate}`;
    } else {
      return undefined;
    }
  }

  try {
    const hostname = new URL(candidate).hostname.replace(/^www\./i, "");
    return hostname || undefined;
  } catch {
    return undefined;
  }
}

function looksLikeSecret(value: string): boolean {
  return (
    /(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,})/.test(
      value,
    ) ||
    /(?:bearer\s+\S+|(?:token|secret|password|passwd|api[_-]?key)=[^\s&]+)/i.test(
      value,
    )
  );
}

/**
 * Sanitizes a fallback command string so it never leaks workspace container IDs,
 * URL query strings/credentials, or secret tokens/headers.
 */
function sanitizeFallbackDetail(text: string): string | undefined {
  let clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;

  // Strip container workspace prefixes like `/workspace/computers/agent_25053d10-.../`.
  clean = clean.replace(/\/workspace\/computers\/agent_[a-zA-Z0-9_-]+\/?/g, "");

  // Strip query strings, fragments, and userinfo from URLs.
  clean = clean.replace(/https?:\/\/[^\s'"]+/gi, (match) => {
    try {
      const parsed = new URL(match);
      const host = parsed.hostname.replace(/^www\./i, "");
      const path = parsed.pathname === "/" ? "" : parsed.pathname;
      return `${host}${path}`;
    } catch {
      return match.replace(/[?#].*$/, "").replace(/:\/\/[^/@]+@/, "://");
    }
  });

  // Redact Authorization/Cookie/API-key headers.
  clean = clean.replace(
    /(-H|--header)\s+(?:'[^']*(?:authorization|cookie|x-api-key|token)[^']*'|"[^"]*(?:authorization|cookie|x-api-key|token)[^"]*")/gi,
    "$1 •••",
  );

  // Redact sensitive flag values (`--token foo`, `--password=bar`, `--api-key baz`).
  clean = clean.replace(
    /(--?(?:token|password|passwd|pwd|secret|api[-_]?key|auth|authorization|bearer|cookie|credential|access[-_]?token)(?:\s+|=))(?:'[^']*'|"[^"]*"|\S+)/gi,
    "$1•••",
  );

  // Redact sensitive env vars (`API_KEY=secret`).
  clean = clean.replace(
    /(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|AUTH|PRIVATE_KEY)[A-Z0-9_]*=)(?:'[^']*'|"[^"]*"|\S+)/gi,
    "$1•••",
  );

  // Redact common raw token patterns (`sk-...`, `ghp_...`, `xoxb-...`, `Bearer ...`).
  clean = clean.replace(
    /\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+)?)\b/g,
    "•••",
  );
  clean = clean.replace(/\b(Bearer)\s+\S+/gi, "$1 •••");

  clean = clean.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return truncateText(clean, FALLBACK_DETAIL_MAX);
}

function summarizeGit(
  args: readonly string[],
  running: boolean,
): CommandSummary | null {
  let idx = 0;
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (!tok.startsWith("-")) break;
    if (GIT_VALUE_FLAGS.has(tok)) {
      idx += 2;
      continue;
    }
    idx++;
  }

  const sub = args[idx]?.toLowerCase();
  const rest = args.slice(idx + 1);
  if (!sub) return null;

  switch (sub) {
    case "status":
      return {
        label: tense(running, "Checking git status", "Checked git status"),
      };
    case "diff":
      return {
        label: tense(running, "Inspecting git diff", "Inspected git diff"),
      };
    case "log":
    case "shortlog":
      return {
        label: tense(running, "Checking git history", "Checked git history"),
      };
    case "clone": {
      let repo: string | undefined;
      for (let i = 0; i < rest.length; i++) {
        const tok = rest[i] ?? "";
        if (tok === "--") {
          const next = rest[i + 1];
          if (next) repo = extractRepoName(next);
          break;
        }
        if (GIT_CLONE_VALUE_FLAGS.has(tok)) {
          i++;
          continue;
        }
        if (tok.startsWith("-")) continue;
        repo = extractRepoName(tok);
        break;
      }
      return {
        label: repo
          ? tense(running, `Cloning ${repo}`, `Cloned ${repo}`)
          : tense(running, "Cloning repository", "Cloned repository"),
      };
    }
    case "pull":
      return {
        label: tense(
          running,
          "Pulling latest changes",
          "Pulled latest changes",
        ),
      };
    case "push":
      return { label: tense(running, "Pushing changes", "Pushed changes") };
    case "commit":
      return {
        label: tense(running, "Committing changes", "Committed changes"),
      };
    case "checkout":
    case "switch":
    case "branch":
      return { label: tense(running, "Switching branch", "Switched branch") };
    case "worktree":
      return {
        label: tense(running, "Managing git worktree", "Updated git worktree"),
      };
    case "fetch":
      return {
        label: tense(running, "Fetching git changes", "Fetched git changes"),
      };
    case "add":
      return { label: tense(running, "Staging changes", "Staged changes") };
    case "stash":
      return { label: tense(running, "Stashing changes", "Stashed changes") };
    case "merge":
      return { label: tense(running, "Merging changes", "Merged changes") };
    case "rebase":
      return { label: tense(running, "Rebasing branch", "Rebased branch") };
    case "show":
      return {
        label: tense(running, "Inspecting git commit", "Inspected git commit"),
      };
    case "rev-parse":
    case "remote":
    case "ls-files":
    case "ls-remote":
      return { label: tense(running, "Checking git repo", "Checked git repo") };
    default:
      return null;
  }
}

function classifyScriptName(
  scriptName: string,
  running: boolean,
): CommandSummary | null {
  const lower = scriptName.toLowerCase();
  if (
    lower === "test" ||
    lower.startsWith("test:") ||
    lower.endsWith(":test") ||
    lower.startsWith("test-") ||
    lower.endsWith("-test") ||
    lower === "vitest" ||
    lower === "jest" ||
    lower === "playwright" ||
    lower === "e2e"
  ) {
    return { label: tense(running, "Running tests", "Ran tests") };
  }
  if (
    lower === "typecheck" ||
    lower === "type-check" ||
    lower === "check-types" ||
    lower === "types" ||
    lower === "tsc" ||
    lower.startsWith("typecheck:") ||
    lower.endsWith(":typecheck")
  ) {
    return { label: tense(running, "Type-checking", "Type-checked") };
  }
  if (
    lower === "lint" ||
    lower.startsWith("lint:") ||
    lower.endsWith(":lint") ||
    lower === "biome" ||
    lower === "eslint" ||
    lower === "check" ||
    lower === "format:check"
  ) {
    return { label: tense(running, "Linting code", "Linted code") };
  }
  if (
    lower === "build" ||
    lower.startsWith("build:") ||
    lower.endsWith(":build") ||
    lower === "compile" ||
    lower === "bundle"
  ) {
    return { label: tense(running, "Building project", "Built project") };
  }
  return null;
}

function summarizePackageManager(
  bin: string,
  args: readonly string[],
  running: boolean,
  depth: number,
): CommandSummary | null {
  let idx = 0;
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (PM_VALUE_FLAGS.has(tok)) {
      idx += 2;
      continue;
    }
    if (tok.startsWith("-")) {
      idx++;
      continue;
    }
    break;
  }

  const sub = args[idx];
  if (!sub) return null;
  const subLower = sub.toLowerCase();

  if (
    subLower === "install" ||
    subLower === "i" ||
    subLower === "ci" ||
    subLower === "add" ||
    subLower === "remove" ||
    subLower === "uninstall" ||
    subLower === "update" ||
    subLower === "upgrade"
  ) {
    return {
      label: tense(
        running,
        "Installing dependencies",
        "Installed dependencies",
      ),
    };
  }

  if (subLower === "test" || subLower === "t") {
    return { label: tense(running, "Running tests", "Ran tests") };
  }

  if (subLower === "x" || subLower === "dlx" || subLower === "exec") {
    const innerWords = args.slice(idx + 1);
    return classifyWords(innerWords, false, running, depth + 1);
  }

  if (subLower === "run") {
    let runIdx = idx + 1;
    while (runIdx < args.length) {
      const tok = args[runIdx] ?? "";
      if (PM_VALUE_FLAGS.has(tok)) {
        runIdx += 2;
        continue;
      }
      if (tok.startsWith("-")) {
        runIdx++;
        continue;
      }
      break;
    }
    const script = args[runIdx];
    if (!script) return null;
    const byName = classifyScriptName(script, running);
    if (byName) return byName;
    if (/\.(?:[cm]?[jt]sx?|sh|py)$/i.test(script)) {
      const base = fileBasename(script);
      if (base) {
        return { label: tense(running, `Running ${base}`, `Ran ${base}`) };
      }
    }
    return null;
  }

  const directScript = classifyScriptName(subLower, running);
  if (directScript) return directScript;

  if (bin === "bun" && /\.(?:[cm]?[jt]sx?)$/i.test(sub)) {
    const base = fileBasename(sub);
    if (base) {
      return { label: tense(running, `Running ${base}`, `Ran ${base}`) };
    }
  }

  return null;
}

function summarizeDocker(
  bin: string,
  args: readonly string[],
  running: boolean,
  depth: number,
): CommandSummary | null {
  let effectiveArgs = args;
  let sub: string | undefined;

  if (bin === "docker-compose") {
    sub = "compose";
  } else {
    let idx = 0;
    while (idx < args.length) {
      const tok = args[idx] ?? "";
      if (!tok.startsWith("-")) break;
      if (DOCKER_GLOBAL_VALUE_FLAGS.has(tok)) {
        idx += 2;
        continue;
      }
      idx++;
    }
    sub = args[idx]?.toLowerCase();
    effectiveArgs = args.slice(idx + 1);
  }

  if (!sub) return null;

  if (sub === "compose") {
    let idx = 0;
    while (idx < effectiveArgs.length) {
      const tok = effectiveArgs[idx] ?? "";
      if (!tok.startsWith("-")) break;
      if (DOCKER_COMPOSE_VALUE_FLAGS.has(tok)) {
        idx += 2;
        continue;
      }
      idx++;
    }
    const composeSub = effectiveArgs[idx]?.toLowerCase();
    const composeRest = effectiveArgs.slice(idx + 1);
    switch (composeSub) {
      case "up":
        return {
          label: tense(running, "Deploying containers", "Deployed containers"),
        };
      case "down":
      case "stop":
        return {
          label: tense(running, "Stopping containers", "Stopped containers"),
        };
      case "build":
        return {
          label: tense(running, "Building Docker image", "Built Docker image"),
        };
      case "logs":
        return {
          label: tense(
            running,
            "Checking container logs",
            "Checked container logs",
          ),
        };
      case "ps":
        return {
          label: tense(running, "Checking containers", "Checked containers"),
        };
      case "restart":
        return {
          label: tense(
            running,
            "Restarting containers",
            "Restarted containers",
          ),
        };
      case "exec":
      case "run":
        return summarizeDockerExec(composeRest, running, depth);
      default:
        return null;
    }
  }

  if (sub === "build") {
    return {
      label: tense(running, "Building Docker image", "Built Docker image"),
    };
  }
  if (sub === "buildx" && effectiveArgs[0]?.toLowerCase() === "build") {
    return {
      label: tense(running, "Building Docker image", "Built Docker image"),
    };
  }
  if (sub === "logs") {
    return {
      label: tense(
        running,
        "Checking container logs",
        "Checked container logs",
      ),
    };
  }
  if (sub === "ps") {
    return {
      label: tense(running, "Checking containers", "Checked containers"),
    };
  }
  if (sub === "restart") {
    return {
      label: tense(running, "Restarting containers", "Restarted containers"),
    };
  }
  if (sub === "stop") {
    return {
      label: tense(running, "Stopping containers", "Stopped containers"),
    };
  }
  if (sub === "exec") {
    return summarizeDockerExec(effectiveArgs, running, depth);
  }

  return null;
}

function summarizeDockerExec(
  args: readonly string[],
  running: boolean,
  depth: number,
): CommandSummary | null {
  let idx = 0;
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (!tok.startsWith("-")) break;
    if (DOCKER_EXEC_VALUE_FLAGS.has(tok)) {
      idx += 2;
      continue;
    }
    idx++;
  }
  // Skip container / service name.
  if (idx >= args.length) return null;
  const innerWords = args.slice(idx + 1);
  if (innerWords.length === 0) return null;

  const firstInner = binaryName(innerWords[0] ?? "");
  if (DB_CLIENTS.has(firstInner)) {
    return { label: tense(running, "Querying database", "Queried database") };
  }

  if (depth < MAX_RECURSION_DEPTH) {
    const inner = summarizeCommandInternal(
      innerWords.join(" "),
      running,
      depth + 1,
    );
    if (!inner.isFallback) {
      return inner.summary;
    }
  }

  return {
    label: tense(running, "Running container command", "Ran container command"),
  };
}

function summarizeSsh(
  args: readonly string[],
  running: boolean,
  depth: number,
): CommandSummary {
  let idx = 0;
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (tok === "--") {
      idx++;
      break;
    }
    if (!tok.startsWith("-")) break;
    if (SSH_VALUE_FLAGS.has(tok)) {
      idx += 2;
      continue;
    }
    idx++;
  }

  const target = args[idx];
  const host = target
    ? (target.includes("@") ? target.slice(target.indexOf("@") + 1) : target)
        .replace(/^\[|\]$/g, "")
        .trim() || undefined
    : undefined;
  const remoteParts = args.slice(idx + 1);

  if (remoteParts.length === 0) {
    return {
      label: tense(running, "Connecting over SSH", "Connected over SSH"),
      ...(host ? { detail: host } : {}),
    };
  }

  const innerCommand = remoteParts.join(" ").trim();
  if (innerCommand && depth < MAX_RECURSION_DEPTH) {
    const inner = summarizeCommandInternal(innerCommand, running, depth + 1);
    if (!inner.isFallback) {
      return {
        label: inner.summary.label,
        ...(host
          ? { detail: host }
          : inner.summary.detail
            ? { detail: inner.summary.detail }
            : {}),
      };
    }
    return {
      label: tense(running, "Running SSH command", "Ran SSH command"),
      ...(host
        ? { detail: host }
        : inner.summary.detail
          ? { detail: inner.summary.detail }
          : {}),
    };
  }

  return {
    label: tense(running, "Running SSH command", "Ran SSH command"),
    ...(host ? { detail: host } : {}),
  };
}

function summarizeSearch(
  args: readonly string[],
  running: boolean,
): CommandSummary {
  let pattern: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i] ?? "";
    if (tok === "--") {
      pattern = args[i + 1];
      break;
    }
    if (tok === "-e" || tok === "--regexp") {
      pattern = args[i + 1];
      break;
    }
    if (tok.startsWith("--regexp=")) {
      pattern = tok.slice("--regexp=".length);
      break;
    }
    if (SEARCH_VALUE_FLAGS.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith("-")) continue;
    pattern = tok;
    break;
  }

  const cleanPattern =
    pattern && !looksLikeSecret(pattern)
      ? truncateText(pattern, PATTERN_DETAIL_MAX)
      : undefined;

  return {
    label: tense(running, "Searching files", "Searched files"),
    ...(cleanPattern ? { detail: cleanPattern } : {}),
  };
}

function summarizeReadFile(
  bin: string,
  args: readonly string[],
  hasOutputRedirect: boolean,
  running: boolean,
): CommandSummary {
  if (bin === "sed") {
    const isInPlace = args.some(
      (tok) =>
        tok === "-i" ||
        tok.startsWith("--in-place") ||
        /^-[a-zA-Z]*i/.test(tok),
    );
    if (isInPlace) {
      return { label: tense(running, "Updating files", "Updated files") };
    }
    let hasExplicitScript = false;
    const positionals: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const tok = args[i] ?? "";
      if (tok === "--") {
        positionals.push(...args.slice(i + 1));
        break;
      }
      if (
        tok === "-e" ||
        tok === "--expression" ||
        tok === "-f" ||
        tok === "--file"
      ) {
        hasExplicitScript = true;
        i++;
        continue;
      }
      if (tok.startsWith("--expression=") || tok.startsWith("--file=")) {
        hasExplicitScript = true;
        continue;
      }
      if (tok.startsWith("-")) continue;
      positionals.push(tok);
    }
    const targetFile = hasExplicitScript ? positionals[0] : positionals[1];
    const base = targetFile ? fileBasename(targetFile) : undefined;
    return {
      label: base
        ? tense(running, `Reading ${base}`, `Read ${base}`)
        : tense(running, "Reading file", "Read file"),
    };
  }

  let targetFile: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i] ?? "";
    if (tok === "--") {
      targetFile = args[i + 1];
      break;
    }
    if ((bin === "head" || bin === "tail") && HEAD_TAIL_VALUE_FLAGS.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith("-")) continue;
    targetFile = tok;
    break;
  }

  if (bin === "cat" && !targetFile && hasOutputRedirect) {
    return { label: tense(running, "Updating files", "Updated files") };
  }

  const base = targetFile ? fileBasename(targetFile) : undefined;
  return {
    label: base
      ? tense(running, `Reading ${base}`, `Read ${base}`)
      : tense(running, "Reading file", "Read file"),
  };
}

function summarizeFetch(
  bin: string,
  args: readonly string[],
  running: boolean,
): CommandSummary {
  const valueFlags = bin === "wget" ? WGET_VALUE_FLAGS : CURL_VALUE_FLAGS;
  let hostname: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const tok = args[i] ?? "";
    if (tok === "--url") {
      const next = args[i + 1];
      if (next) hostname = extractHostname(next);
      if (hostname) break;
      i++;
      continue;
    }
    if (tok.startsWith("--url=")) {
      hostname = extractHostname(tok.slice("--url=".length));
      if (hostname) break;
      continue;
    }
    if (valueFlags.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith("-")) continue;
    const found = extractHostname(tok);
    if (found) {
      hostname = found;
      break;
    }
  }

  return {
    label: hostname
      ? tense(running, `Fetching ${hostname}`, `Fetched ${hostname}`)
      : tense(running, "Fetching URL", "Fetched URL"),
  };
}

function summarizePython(
  args: readonly string[],
  running: boolean,
): CommandSummary | null {
  for (let i = 0; i < args.length; i++) {
    const tok = args[i] ?? "";
    if (tok === "-m") {
      const mod = args[i + 1]?.toLowerCase();
      const modRest = args.slice(i + 2);
      if (mod === "pytest" || mod === "unittest") {
        return { label: tense(running, "Running tests", "Ran tests") };
      }
      if (mod === "pip" && modRest[0]?.toLowerCase() === "install") {
        return {
          label: tense(
            running,
            "Installing dependencies",
            "Installed dependencies",
          ),
        };
      }
      if (mod === "mypy" || mod === "pyright") {
        return { label: tense(running, "Type-checking", "Type-checked") };
      }
      if (mod === "ruff" || mod === "flake8" || mod === "pylint") {
        return { label: tense(running, "Linting code", "Linted code") };
      }
      return null;
    }
    if (tok === "-c") {
      return null;
    }
    if (tok === "-W" || tok === "-X") {
      i++;
      continue;
    }
    if (tok.startsWith("-")) continue;
    const base = fileBasename(tok);
    if (base) {
      return { label: tense(running, `Running ${base}`, `Ran ${base}`) };
    }
    break;
  }
  return null;
}

function summarizeScriptRunner(
  bin: string,
  args: readonly string[],
  running: boolean,
): CommandSummary | null {
  let idx = 0;
  if (bin === "deno" && args[0]?.toLowerCase() === "run") {
    idx = 1;
  }
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (tok === "-e" || tok === "--eval" || tok === "-p" || tok === "--print") {
      return null;
    }
    if (
      tok === "-r" ||
      tok === "--require" ||
      tok === "--import" ||
      tok === "--env-file" ||
      tok === "--loader" ||
      tok === "--config"
    ) {
      idx += 2;
      continue;
    }
    if (tok.startsWith("-")) {
      idx++;
      continue;
    }
    const base = fileBasename(tok);
    if (base && (base.includes(".") || tok.includes("/"))) {
      return { label: tense(running, `Running ${base}`, `Ran ${base}`) };
    }
    break;
  }
  return null;
}

function classifyWords(
  words: readonly string[],
  hasOutputRedirect: boolean,
  running: boolean,
  depth: number,
): CommandSummary | null {
  const first = words[0];
  if (!first) return null;

  const bin = binaryName(first);
  const args = words.slice(1);

  // Git
  if (bin === "git") {
    return summarizeGit(args, running);
  }

  // Package executors (`npx`, `bunx`, `pnpx`)
  if (bin === "npx" || bin === "bunx" || bin === "pnpx") {
    let idx = 0;
    while (idx < args.length) {
      const tok = args[idx] ?? "";
      if (tok === "-p" || tok === "--package" || tok === "--cwd") {
        idx += 2;
        continue;
      }
      if (tok.startsWith("-")) {
        idx++;
        continue;
      }
      break;
    }
    if (depth < MAX_RECURSION_DEPTH && idx < args.length) {
      return classifyWords(args.slice(idx), false, running, depth + 1);
    }
    return null;
  }

  // Package managers (`bun`, `npm`, `pnpm`, `yarn`)
  if (bin === "bun" || bin === "npm" || bin === "pnpm" || bin === "yarn") {
    return summarizePackageManager(bin, args, running, depth);
  }

  // Direct test / typecheck / lint / build tools
  if (
    bin === "vitest" ||
    bin === "jest" ||
    bin === "pytest" ||
    bin === "playwright" ||
    bin === "mocha" ||
    bin === "ava"
  ) {
    return { label: tense(running, "Running tests", "Ran tests") };
  }

  if (bin === "tsc" || bin === "pyright" || bin === "mypy") {
    return { label: tense(running, "Type-checking", "Type-checked") };
  }

  if (
    bin === "biome" ||
    bin === "eslint" ||
    bin === "oxlint" ||
    bin === "ruff" ||
    bin === "flake8" ||
    bin === "pylint" ||
    bin === "prettier"
  ) {
    return { label: tense(running, "Linting code", "Linted code") };
  }

  if (
    (bin === "vite" || bin === "next" || bin === "turbo" || bin === "tsup") &&
    args[0]?.toLowerCase() === "build"
  ) {
    return { label: tense(running, "Building project", "Built project") };
  }

  // Rust / Go / Python package tools
  if (bin === "cargo") {
    const sub = args[0]?.toLowerCase();
    if (sub === "test") {
      return { label: tense(running, "Running tests", "Ran tests") };
    }
    if (sub === "build") {
      return { label: tense(running, "Building project", "Built project") };
    }
    if (sub === "check") {
      return { label: tense(running, "Type-checking", "Type-checked") };
    }
    if (sub === "clippy" || sub === "fmt") {
      return { label: tense(running, "Linting code", "Linted code") };
    }
    if (sub === "fetch" || sub === "add" || sub === "install") {
      return {
        label: tense(
          running,
          "Installing dependencies",
          "Installed dependencies",
        ),
      };
    }
  }

  if (bin === "go") {
    const sub = args[0]?.toLowerCase();
    if (sub === "test") {
      return { label: tense(running, "Running tests", "Ran tests") };
    }
    if (sub === "build") {
      return { label: tense(running, "Building project", "Built project") };
    }
    if (sub === "vet") {
      return { label: tense(running, "Linting code", "Linted code") };
    }
    if (sub === "get" || sub === "mod") {
      return {
        label: tense(
          running,
          "Installing dependencies",
          "Installed dependencies",
        ),
      };
    }
  }

  if (bin === "pip" || bin === "pip3") {
    const sub = args[0]?.toLowerCase();
    if (sub === "install") {
      return {
        label: tense(
          running,
          "Installing dependencies",
          "Installed dependencies",
        ),
      };
    }
  }

  if (bin === "uv") {
    const sub = args[0]?.toLowerCase();
    if (
      sub === "sync" ||
      sub === "add" ||
      (sub === "pip" && args[1]?.toLowerCase() === "install")
    ) {
      return {
        label: tense(
          running,
          "Installing dependencies",
          "Installed dependencies",
        ),
      };
    }
    if (sub === "run" && depth < MAX_RECURSION_DEPTH) {
      return classifyWords(args.slice(1), false, running, depth + 1);
    }
  }

  if (bin === "poetry") {
    const sub = args[0]?.toLowerCase();
    if (sub === "install" || sub === "add") {
      return {
        label: tense(
          running,
          "Installing dependencies",
          "Installed dependencies",
        ),
      };
    }
    if (sub === "run" && depth < MAX_RECURSION_DEPTH) {
      return classifyWords(args.slice(1), false, running, depth + 1);
    }
  }

  // SSH
  if (bin === "ssh") {
    return summarizeSsh(args, running, depth);
  }

  // Docker & databases
  if (bin === "docker" || bin === "docker-compose") {
    return summarizeDocker(bin, args, running, depth);
  }

  if (DB_CLIENTS.has(bin)) {
    return { label: tense(running, "Querying database", "Queried database") };
  }

  // Search & file inspection
  if (
    bin === "rg" ||
    bin === "grep" ||
    bin === "egrep" ||
    bin === "fgrep" ||
    bin === "ack" ||
    bin === "ag"
  ) {
    return summarizeSearch(args, running);
  }

  if (bin === "find" || bin === "fd") {
    return { label: tense(running, "Finding files", "Found files") };
  }

  if (
    bin === "ls" ||
    bin === "ll" ||
    bin === "la" ||
    bin === "tree" ||
    bin === "exa" ||
    bin === "eza"
  ) {
    return { label: tense(running, "Listing files", "Listed files") };
  }

  if (
    bin === "cat" ||
    bin === "head" ||
    bin === "tail" ||
    bin === "sed" ||
    bin === "less" ||
    bin === "more" ||
    bin === "bat" ||
    bin === "nl"
  ) {
    return summarizeReadFile(bin, args, hasOutputRedirect, running);
  }

  if (
    bin === "mkdir" ||
    bin === "cp" ||
    bin === "mv" ||
    bin === "rm" ||
    bin === "rmdir" ||
    bin === "touch" ||
    bin === "chmod" ||
    bin === "chown" ||
    bin === "ln" ||
    bin === "tee"
  ) {
    return { label: tense(running, "Updating files", "Updated files") };
  }

  // Network
  if (bin === "curl" || bin === "wget" || bin === "http" || bin === "xh") {
    return summarizeFetch(bin, args, running);
  }

  // Scripts
  if (bin === "python" || bin === "python3") {
    return summarizePython(args, running);
  }

  if (
    bin === "node" ||
    bin === "tsx" ||
    bin === "ts-node" ||
    bin === "deno" ||
    bin === "ruby" ||
    bin === "perl" ||
    bin === "php" ||
    SHELL_WRAPPERS.has(bin)
  ) {
    return summarizeScriptRunner(bin, args, running);
  }

  // Standalone boilerplate if nothing else followed it
  if (bin === "cd" || bin === "pushd" || bin === "popd") {
    return {
      label: tense(running, "Changing directory", "Changed directory"),
    };
  }
  if (
    bin === "export" ||
    bin === "set" ||
    bin === "unset" ||
    bin === "source" ||
    bin === "."
  ) {
    return {
      label: tense(running, "Updating environment", "Updated environment"),
    };
  }

  return null;
}

function summarizeCommandInternal(
  rawCommand: string,
  running: boolean,
  depth: number,
): { summary: CommandSummary; isFallback: boolean } {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return {
      summary: { label: tense(running, "Running command", "Ran command") },
      isFallback: true,
    };
  }

  const prepared = preparePrimaryCommand(trimmed);
  const classified = classifyWords(
    prepared.words,
    prepared.hasOutputRedirect,
    running,
    depth,
  );
  if (classified) {
    return { summary: classified, isFallback: false };
  }

  const detail = sanitizeFallbackDetail(prepared.primaryText);
  return {
    summary: {
      label: tense(running, "Running command", "Ran command"),
      ...(detail ? { detail } : {}),
    },
    isFallback: true,
  };
}

/**
 * Produces a short, human-readable label (and optional clean detail) for a shell command.
 * When an explicit `summary` override is provided by the tool input, it is used directly.
 */
export function summarizeShellCommand(
  rawCommand: string,
  running: boolean,
  summary?: string,
): CommandSummary {
  const explicit = summary
    ?.replace(/\s+/g, " ")
    .trim()
    .replace(/(?:\.{3}|…)+$/, "")
    .trim();
  if (explicit) {
    return { label: explicit };
  }

  return summarizeCommandInternal(rawCommand, running, 0).summary;
}
