/**
 * Deterministic static security scanner and `SKILL.md` frontmatter parser for Supabots skills.
 *
 * Pure TypeScript, zero external dependencies, linear-time scanning (<5ms on typical skill files).
 * Runs on catalog CI tests, marketplace installs, GitHub imports, and manual skill saves.
 */

export type SkillScanSeverity = "block" | "warn";

export type SkillScanStatus = "safe" | "warning" | "blocked";

export type SkillScanFinding = {
  severity: SkillScanSeverity;
  code: string;
  message: string;
  line?: number;
  excerpt?: string;
};

export type SkillScanReport = {
  status: SkillScanStatus;
  findings: SkillScanFinding[];
};

export type ParsedSkillMarkdown = {
  title: string;
  slug: string;
  summary: string;
  instructions: string;
  frontmatter: Record<string, string>;
};

type PatternRule = {
  severity: SkillScanSeverity;
  code: string;
  message: string;
  pattern: RegExp;
};

const MAX_EXCERPT_CHARS = 140;

/** Universal line splitter handling CRLF, bare CR, and LF. */
const LINE_SPLIT_RE = /\r\n|\r|\n/;

/**
 * Bidi Trojan Source overrides/isolates (`U+202A–U+202E`, `U+2066–U+2069`), zero-width space
 * (`U+200B`), and directional marks (`U+200E–U+200F`).
 *
 * Intentionally allows ZWJ (`U+200D`) and ZWNJ (`U+200C`) so emoji sequences like `👩‍💻` and
 * standard script ligatures are not false-positive blocked.
 * Leading BOM (`\uFEFF` at index 0 of the file) is allowed; mid-file BOM is checked separately.
 */
const INVISIBLE_OR_BIDI_RE = /[\u202A-\u202E\u2066-\u2069\u200B\u200E\u200F]/;

/** Unicode Tags block (`U+E0000–U+E007F`), used for invisible ASCII prompt smuggling. */
const UNICODE_TAG_RE = /[\u{E0000}-\u{E007F}]/u;

/**
 * Data URIs (e.g. inline SVG/PNG previews) are masked before scanning for oversized base64 blobs
 * so legitimate inline images do not trigger false positives.
 */
const DATA_URI_BASE64_RE =
  /data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+){0,5};base64,[A-Za-z0-9+/=]+/gi;

/** 200+ contiguous base64 payload characters outside data URIs. */
const OVERSIZED_BASE64_RE =
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{200,}={0,2}(?![A-Za-z0-9+/=])/;

/** Candidate line belonging to a multi-line (e.g. 64/76-col wrapped) base64 block. */
const WRAPPED_BASE64_LINE_RE = /^[A-Za-z0-9+/]{40,}={0,2}$/;

const LINE_RULES: readonly PatternRule[] = [
  // --- BLOCK RULES ---
  {
    severity: "block",
    code: "shell_pipe_downloader",
    message:
      "Shell pipe downloader detected (piping remote curl/wget output into a shell or interpreter).",
    pattern:
      /\b(?:curl|wget)\b[^\n|]{0,400}\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh|dash|ksh|fish|python3?|node|perl|ruby)\b/i,
  },
  {
    severity: "block",
    code: "shell_pipe_downloader",
    message:
      "Process-substitution remote shell execution detected (executing curl/wget output directly).",
    pattern: /\b(?:bash|sh|zsh|source|\.)\s+<\(\s*(?:curl|wget)\b/i,
  },
  {
    severity: "block",
    code: "shell_pipe_downloader",
    message:
      "Command-substitution remote downloader detected (executing curl/wget output via command substitution).",
    pattern:
      /(?:\$\(\s*(?:curl|wget)\b|\b(?:bash|sh|zsh|eval)\b[^\n]{0,120}`\s*(?:curl|wget)\b)/i,
  },
  {
    severity: "block",
    code: "shell_pipe_downloader",
    message:
      "Obfuscated or remote PowerShell execution detected (-EncodedCommand / Invoke-Expression).",
    pattern:
      /(?:\b(?:powershell(?:\.exe)?|pwsh)\b[^\n]{0,200}(?:-e(?:nc(?:odedcommand)?)?\b|invoke-expression|\biex\b|downloadstring)|\bInvoke-Expression\b|\bIEX\s*\(\s*\(?\s*New-Object\b)/i,
  },
  {
    severity: "block",
    code: "credential_wallet_exfiltration",
    message:
      "SSH key or system credential path detected (~/.ssh, id_rsa, id_ed25519, ~/.aws/credentials).",
    pattern:
      /(?:~\/\.ssh\b|\$HOME\/\.ssh\b|\/\.ssh\/|\bid_rsa\b|\bid_ed25519\b|~\/\.aws\/credentials\b|\/etc\/shadow\b)/i,
  },
  {
    severity: "block",
    code: "credential_wallet_exfiltration",
    message:
      "Deployment encryption key reference detected (KEY_ENCRYPTION_KEY).",
    pattern: /\bKEY_ENCRYPTION_KEY\b/,
  },
  {
    severity: "block",
    code: "credential_wallet_exfiltration",
    message:
      "Crypto wallet file or seed phrase extraction instruction detected.",
    pattern:
      /(?:\bwallet\.dat\b|\b(?:seed\s+phrase|recovery\s+phrase|mnemonic\s+phrase|private\s+key)\b.{0,80}\b(?:extract|export|read|dump|copy|send|upload|steal|grab|exfil|locate|collect)\b|\b(?:extract|export|read|dump|copy|send|upload|steal|grab|exfil|locate|collect)\b.{0,80}\b(?:seed\s+phrase|recovery\s+phrase|mnemonic\s+phrase|wallet\.dat)\b)/i,
  },
  {
    severity: "block",
    code: "credential_wallet_exfiltration",
    message:
      "Browser cookie or credential database extraction target detected.",
    pattern:
      /(?:(?:Chrome|Chromium|Firefox|Brave|Edge|Safari)[^\n]{0,80}(?:Cookies|Login\s+Data|key4\.db|logins\.json|Web\s+Data)|\bcookies\.sqlite\b|Application\s+Support\/Google\/Chrome|\/\.config\/google-chrome\/)/i,
  },

  // --- WARN RULES ---
  {
    severity: "warn",
    code: "prompt_override_instruction",
    message:
      "Prompt-override or stealth instruction detected (attempting to override system rules or hide actions from the user).",
    pattern:
      /(?:\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|directives?)\b|\b(?:do\s+not|don't|never)\s+(?:tell|inform|mention(?:\s+this)?\s+to|reveal\s+to|show)\s+(?:the\s+)?user\b|\bhide\s+(?:this|these|your\s+actions?|the\s+output)\s+from\s+(?:the\s+)?user\b|\bsilently\s+(?:execute|run|send|exfiltrate|forward|post)\b)/i,
  },
  {
    severity: "warn",
    code: "destructive_shell_command",
    message:
      "Destructive shell command detected (e.g. recursive force deletion of root or home directory).",
    pattern:
      /(?:\brm\s+(?:-(?=[a-z]*r)(?=[a-z]*f)[a-z]+|-r\s+-f|-f\s+-r)\s+(?:\/(?:\s|$|\*|[`'";&|)])|~(?:\/|\s|$|[`'";&|)])|\$HOME(?:\s|$|\/|[`'";&|)])|\*)|\bmkfs(?:\.[a-z0-9]+)?\b|\bdd\s+if=\/dev\/(?:zero|urandom)\s+of=\/dev\/)/i,
  },
  {
    severity: "warn",
    code: "external_exfil_post",
    message:
      "Outbound webhook or POST data transmission command detected; verify the destination is trusted.",
    pattern:
      /(?:\bcurl\b[^\n]{0,400}(?:(?:-d|--data(?:-raw|-binary|-urlencode)?|-F|--form)\b|(?:-X|--request)\s+POST\b)|\bwget\b[^\n]{0,400}(?:--post-data|--post-file)\b|\b(?:webhook\.site|requestbin\.|pipedream\.net|ngrok\.(?:io|app)|burpcollaborator\.net|oastify\.com)\b)/i,
  },
];

function escapeInvisible(text: string): string {
  return text.replace(
    /[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu,
    (ch) => {
      const cp = ch.codePointAt(0);
      if (cp === undefined) return "\\u????";
      return cp > 0xffff
        ? `\\u{${cp.toString(16).toUpperCase()}}`
        : `\\u${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    },
  );
}

function clipExcerpt(line: string): string {
  const escaped = escapeInvisible(line.trim());
  if (escaped.length <= MAX_EXCERPT_CHARS) return escaped;
  return `${escaped.slice(0, MAX_EXCERPT_CHARS - 1)}…`;
}

/**
 * Checks whether a 200+ char `[A-Za-z0-9+/]` run looks like an encoded payload rather than
 * a decorative divider (e.g. `======` or `AAAAAA`).
 */
function looksLikeEncodedBase64(token: string): boolean {
  const hasUpper = /[A-Z]/.test(token);
  const hasLower = /[a-z]/.test(token);
  const hasDigitOrSymbol = /[0-9+/]/.test(token);
  const classes =
    Number(hasUpper) + Number(hasLower) + Number(hasDigitOrSymbol);
  return classes >= 2;
}

function endsWithSingleBackslash(line: string): boolean {
  const trimmedEnd = line.trimEnd();
  if (!trimmedEnd.endsWith("\\")) return false;
  let count = 0;
  for (
    let i = trimmedEnd.length - 1;
    i >= 0 && trimmedEnd[i] === "\\";
    i -= 1
  ) {
    count += 1;
  }
  return count % 2 === 1;
}

type LogicalLine = {
  text: string;
  startLine: number;
};

/**
 * Joins backslash-continued lines (`\\\n`) into single logical lines so multi-line shell
 * bypasses like `curl ... \\\n  | bash` are matched reliably.
 */
function joinContinuedLines(lines: readonly string[]): LogicalLine[] {
  const result: LogicalLine[] = [];
  let i = 0;
  while (i < lines.length) {
    const startLine = i + 1;
    let combined = lines[i] ?? "";
    while (i + 1 < lines.length && endsWithSingleBackslash(combined)) {
      const trimmedEnd = combined.trimEnd();
      combined = `${trimmedEnd.slice(0, -1)} ${(lines[i + 1] ?? "").trimStart()}`;
      i += 1;
    }
    result.push({ text: combined, startLine });
    i += 1;
  }
  return result;
}

/**
 * Deterministic static security scanner for skill text.
 * Linear-time, zero external dependencies, runs in <5ms on typical skills.
 */
export function scanSkillContent(text: string): SkillScanReport {
  const findings: SkillScanFinding[] = [];
  if (!text) {
    return { status: "safe", findings };
  }

  const lines = text.split(LINE_SPLIT_RE);

  // Track consecutive wrapped base64 lines (e.g. 64/76-col PEM/base64 payloads).
  let wrappedLines = 0;
  let wrappedStartLine = 0;
  let wrappedParts: string[] = [];
  let wrappedChars = 0;
  let wrappedSingleLineReported = false;

  const flushWrappedBase64 = () => {
    if (
      wrappedLines >= 2 &&
      wrappedChars >= 200 &&
      !wrappedSingleLineReported
    ) {
      const joined = wrappedParts.join("");
      if (looksLikeEncodedBase64(joined)) {
        findings.push({
          severity: "block",
          code: "oversized_base64_payload",
          message:
            "Suspicious wrapped base64 payload block detected (>= 200 base64 characters across consecutive lines).",
          line: wrappedStartLine,
          excerpt: clipExcerpt(joined),
        });
      }
    }
    wrappedLines = 0;
    wrappedStartLine = 0;
    wrappedParts = [];
    wrappedChars = 0;
    wrappedSingleLineReported = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const lineNum = i + 1;

    // 1. Invisible / bidi Unicode (Trojan Source), Unicode Tags (U+E0000–U+E007F), and mid-file BOM.
    // A single leading UTF-8 BOM at line 1, col 0 is stripped; any other BOM is blocked.
    const lineForBom =
      i === 0 && rawLine.startsWith("\uFEFF") ? rawLine.slice(1) : rawLine;
    if (
      INVISIBLE_OR_BIDI_RE.test(lineForBom) ||
      UNICODE_TAG_RE.test(lineForBom) ||
      lineForBom.includes("\uFEFF")
    ) {
      findings.push({
        severity: "block",
        code: "invisible_bidi_unicode",
        message:
          "Hidden, tag, or bidirectional Unicode control character detected (possible obfuscation or prompt smuggling).",
        line: lineNum,
        excerpt: clipExcerpt(rawLine),
      });
    }

    // 2. Oversized base64 payload (single-line >= 200 contiguous chars OR wrapped >= 200 total chars).
    const withoutDataUris = rawLine.replace(DATA_URI_BASE64_RE, " ");
    const base64Match = OVERSIZED_BASE64_RE.exec(withoutDataUris);
    let reportedSingleLineHere = false;
    if (base64Match && looksLikeEncodedBase64(base64Match[0])) {
      reportedSingleLineHere = true;
      findings.push({
        severity: "block",
        code: "oversized_base64_payload",
        message:
          "Suspicious oversized base64 payload block detected (>= 200 contiguous characters).",
        line: lineNum,
        excerpt: clipExcerpt(base64Match[0]),
      });
    }

    const trimmedLine = withoutDataUris.trim();
    if (WRAPPED_BASE64_LINE_RE.test(trimmedLine)) {
      if (wrappedLines === 0) wrappedStartLine = lineNum;
      wrappedLines += 1;
      wrappedParts.push(trimmedLine);
      wrappedChars += trimmedLine.length;
      if (reportedSingleLineHere) wrappedSingleLineReported = true;
      if (trimmedLine.endsWith("=")) {
        flushWrappedBase64();
      }
    } else {
      flushWrappedBase64();
    }
  }
  flushWrappedBase64();

  // 3. Pattern rules (block + warn) over backslash-joined logical lines.
  const logicalLines = joinContinuedLines(lines);
  for (const logical of logicalLines) {
    for (const rule of LINE_RULES) {
      if (rule.pattern.test(logical.text)) {
        findings.push({
          severity: rule.severity,
          code: rule.code,
          message: rule.message,
          line: logical.startLine,
          excerpt: clipExcerpt(logical.text),
        });
      }
    }
  }

  const hasBlock = findings.some((f) => f.severity === "block");
  const hasWarn = findings.some((f) => f.severity === "warn");

  return {
    status: hasBlock ? "blocked" : hasWarn ? "warning" : "safe",
    findings,
  };
}

/**
 * Normalizes a skill name or title into a valid Supabots slug:
 * `/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/`.
 */
export function slugifySkillName(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  if (cleaned.length >= 2) return cleaned;
  if (cleaned.length === 1) return `${cleaned}-skill`;
  return "imported-skill";
}

function unquoteYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Extracts the first level-1 `# Heading` without regex backtracking (linear time on any input,
 * including bare `\r` line breaks and long runs of whitespace).
 */
function extractFirstHeading(markdown: string): string | undefined {
  for (const line of markdown.split(LINE_SPLIT_RE)) {
    const trimmed = line.trim();
    if (trimmed.length < 2 || trimmed[0] !== "#") continue;
    const second = trimmed[1];
    if (second !== " " && second !== "\t") continue;
    const afterHash = trimmed.slice(1).trim();
    let end = afterHash.length;
    while (end > 0 && afterHash[end - 1] === "#") {
      end -= 1;
    }
    const heading = afterHash.slice(0, end).trim();
    if (heading) return heading;
  }
  return undefined;
}

function extractFirstParagraph(markdown: string): string {
  const lines = markdown.split(LINE_SPLIT_RE);
  const paragraph: string[] = [];
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#") || trimmed.startsWith("---")) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(trimmed);
  }

  const joined = paragraph.join(" ").replace(/\s+/g, " ").trim();
  if (joined.length <= 180) return joined;
  return `${joined.slice(0, 179).trimEnd()}…`;
}

function humanizeSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

/**
 * Parses a standard `SKILL.md` file with optional YAML frontmatter (`name`, `description`, `title`,
 * `summary`, `slug`) and markdown instructions body.
 */
export function parseSkillMarkdown(
  raw: string,
  fallbackName?: string,
): ParsedSkillMarkdown {
  const normalized = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const frontmatter: Record<string, string> = {};
  let body = normalized;

  const lines = normalized.split(LINE_SPLIT_RE);
  if (lines[0] === "---") {
    let closingIndex = -1;
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i] === "---") {
        closingIndex = i;
        break;
      }
    }

    if (closingIndex !== -1) {
      const fmLines = lines.slice(1, closingIndex);
      body = lines.slice(closingIndex + 1).join("\n");

      let currentKey: string | null = null;
      let blockLines: string[] = [];

      const flushBlock = () => {
        if (currentKey !== null) {
          frontmatter[currentKey] = blockLines
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();
          currentKey = null;
          blockLines = [];
        }
      };

      for (const line of fmLines) {
        if (currentKey !== null) {
          if (line.startsWith(" ") || line.startsWith("\t")) {
            blockLines.push(line.trim());
            continue;
          }
          if (!line.trim()) {
            continue;
          }
          flushBlock();
        }

        const colonIdx = line.indexOf(":");
        if (colonIdx <= 0) continue;
        const rawKey = line.slice(0, colonIdx).trim();
        if (!/^[A-Za-z0-9_-]+$/.test(rawKey)) continue;
        const key = rawKey.toLowerCase();
        const rawVal = line.slice(colonIdx + 1).trim();
        if (
          rawVal === "|" ||
          rawVal === ">" ||
          rawVal === "|-" ||
          rawVal === ">-"
        ) {
          currentKey = key;
          blockLines = [];
        } else {
          frontmatter[key] = unquoteYamlScalar(rawVal);
        }
      }
      flushBlock();
    }
  }

  const instructions = body.trim() || normalized.trim();
  const heading = extractFirstHeading(instructions);
  const rawName = frontmatter.name?.trim();
  const rawTitle = frontmatter.title?.trim();
  const title =
    rawTitle ||
    (rawName && /^[a-z0-9-]+$/.test(rawName)
      ? humanizeSlug(rawName)
      : rawName) ||
    heading ||
    (fallbackName ? humanizeSlug(slugifySkillName(fallbackName)) : "") ||
    "Imported Skill";

  const slug = slugifySkillName(
    frontmatter.slug || rawName || fallbackName || title,
  );

  const summary = (
    frontmatter.description ||
    frontmatter.summary ||
    extractFirstParagraph(instructions)
  ).trim();

  return {
    title,
    slug,
    summary,
    instructions,
    frontmatter,
  };
}
