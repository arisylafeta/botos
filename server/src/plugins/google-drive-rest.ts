import { cutAtCodeUnits } from "../channels/text";
import { appsPage } from "../edition";
import type { McpCallResult, McpTool } from "./connector-types";
import { MAX_RESULT_CHARS } from "./mcp";

const REQUEST_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 25;
const FILE_FIELDS =
  "id,name,mimeType,modifiedTime,webViewLink,size,owners(emailAddress)";
const SHARED_DRIVES = { supportsAllDrives: "true" } as const;
const SHARED_DRIVE_ITEMS = {
  ...SHARED_DRIVES,
  includeItemsFromAllDrives: "true",
} as const;
const EXPORTABLE: ReadonlyMap<string, string> = new Map([
  ["application/vnd.google-apps.document", "text/plain"],
  ["application/vnd.google-apps.spreadsheet", "text/csv"],
  ["application/vnd.google-apps.presentation", "text/plain"],
]);

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "search_files",
    description:
      "Search the files in your Google Drive by name and full text. Returns matching files with their names, types, last modified times and links.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "What to look for, in file names and file contents.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "list_recent_files",
    description:
      "List the files in your Google Drive that changed most recently, newest first.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_file_metadata",
    description:
      "Get the name, type, size, owner, last modified time and link for one file, by its id.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "The file's Drive id." },
      },
      required: ["fileId"],
    },
  },
  {
    name: "read_file_content",
    description:
      "Read the text of one file in your Google Drive, by its id. Google Docs, Sheets and Slides are exported as text.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "The file's Drive id." },
      },
      required: ["fileId"],
    },
  },
]);

type Connection = { url: string; token?: string };

export const listNeedsCredential = false;
export const listIsThisCode = true;

export async function listTools(_connection: Connection): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

async function request(
  connection: Connection,
  path: string,
  query: Record<string, string>,
): Promise<{ ok: true; response: Response } | { ok: false; message: string }> {
  if (!connection.token) {
    return { ok: false, message: "No credential was available for this call." };
  }
  const url = new URL(`${connection.url.replace(/\/+$/, "")}${path}`);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${connection.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error && error.name === "TimeoutError"
          ? "Google Drive did not answer in time."
          : `Google Drive could not be reached: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let detail = "";
    try {
      const parsed = JSON.parse(body) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string") {
        detail = parsed.error.message;
      }
    } catch {}
    return {
      ok: false,
      message: detail
        ? `Google Drive refused this request (${response.status}): ${detail}`
        : `Google Drive refused this request (${response.status}).`,
    };
  }
  return { ok: true, response };
}

function isTextual(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("text/")) return true;
  return [
    "application/json",
    "application/xml",
    "application/xhtml+xml",
    "application/javascript",
    "application/x-ndjson",
    "application/yaml",
    "application/x-yaml",
    "application/sql",
    "application/toml",
  ].includes(type);
}

type DriveFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  webViewLink?: string;
  size?: string;
  owners?: { emailAddress?: string }[];
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
};

const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

function fileLine(file: DriveFile): string {
  const name = file.name ?? "(untitled)";
  const parts = [
    file.webViewLink
      ? `[${name.replace(/\[/g, "\\[").replace(/\]/g, "\\]")}](${file.webViewLink})`
      : name,
  ];
  if (file.mimeType) parts.push(file.mimeType);
  if (file.modifiedTime) parts.push(`modified ${file.modifiedTime}`);
  if (file.id) parts.push(`id: ${file.id}`);
  return `- ${parts.join(" · ")}`;
}

const NOT_TRASHED = "trashed = false";
const driveQuery = (query: string) => {
  const escaped = query.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return `(name contains '${escaped}' or fullText contains '${escaped}') and ${NOT_TRASHED}`;
};

function asResult(text: string, cut = false): McpCallResult {
  const joined = text.trim();
  if (joined === "") {
    return {
      text: "The tool returned no content. Nothing was found, so there is nothing here to answer from.",
      isError: false,
      truncated: false,
    };
  }
  if (joined.length <= MAX_RESULT_CHARS && !cut) {
    return { text: joined, isError: false, truncated: false };
  }
  return {
    text: `${cutAtCodeUnits(joined, MAX_RESULT_CHARS)}\n\n[truncated: ${cut ? "the file is longer than this" : `the tool returned ${joined.length} characters`}]`,
    isError: false,
    truncated: true,
  };
}

async function readOpening(
  response: Response,
): Promise<{ text: string; cut: boolean }> {
  if (!response.body) return { text: "", cut: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), cut: false };
      text += decoder.decode(value, { stream: true });
      if (text.length > MAX_RESULT_CHARS) return { text, cut: true };
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const failure = (message: string): McpCallResult => ({
  text: message,
  isError: true,
  truncated: false,
});

export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const stringArg = (key: string): string | null => {
    const value = args[key];
    return typeof value === "string" && value.trim() !== "" ? value : null;
  };
  if (toolName === "search_files" || toolName === "list_recent_files") {
    const query = stringArg("query");
    if (toolName === "search_files" && !query) {
      return failure("A search needs something to search for.");
    }
    const result = await request(connection, "/files", {
      ...SHARED_DRIVE_ITEMS,
      pageSize: String(PAGE_SIZE),
      fields: `files(${FILE_FIELDS})`,
      ...(query
        ? { q: driveQuery(query) }
        : { q: NOT_TRASHED, orderBy: "modifiedTime desc" }),
    });
    if (!result.ok) return failure(result.message);
    const body = (await result.response.json()) as { files?: DriveFile[] };
    const files = body.files ?? [];
    return asResult(files.map(fileLine).join("\n"));
  }
  if (toolName === "get_file_metadata") {
    const fileId = stringArg("fileId");
    if (!fileId) return failure("A file id is needed to look a file up.");
    const result = await request(
      connection,
      `/files/${encodeURIComponent(fileId)}`,
      { ...SHARED_DRIVES, fields: FILE_FIELDS },
    );
    if (!result.ok) return failure(result.message);
    const file = (await result.response.json()) as DriveFile;
    const owner = file.owners?.[0]?.emailAddress;
    return asResult(
      [
        fileLine(file),
        file.size ? `size: ${file.size} bytes` : null,
        owner ? `owner: ${owner}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (toolName === "read_file_content") {
    const fileId = stringArg("fileId");
    if (!fileId) return failure("A file id is needed to read a file.");
    const metadata = await request(
      connection,
      `/files/${encodeURIComponent(fileId)}`,
      {
        ...SHARED_DRIVES,
        fields: "id,name,mimeType,shortcutDetails(targetId,targetMimeType)",
      },
    );
    if (!metadata.ok) return failure(metadata.message);
    let file = (await metadata.response.json()) as DriveFile;
    let readId = fileId;
    if (file.mimeType === SHORTCUT_MIME) {
      const targetId = file.shortcutDetails?.targetId?.trim();
      if (!targetId) {
        return failure(
          `${file.name ?? fileId} is a shortcut that does not name a file.`,
        );
      }
      const target = await request(
        connection,
        `/files/${encodeURIComponent(targetId)}`,
        { ...SHARED_DRIVES, fields: "id,name,mimeType" },
      );
      if (!target.ok) return failure(target.message);
      file = (await target.response.json()) as DriveFile;
      readId = targetId;
    }
    const exportAs = file.mimeType ? EXPORTABLE.get(file.mimeType) : undefined;
    if (!exportAs && !isTextual(file.mimeType)) {
      return failure(
        `${file.name ?? fileId} is a ${file.mimeType ?? "binary"} file, which this connector cannot read as text. Its metadata and link are available, and somebody can open it themselves.`,
      );
    }
    const content = exportAs
      ? await request(
          connection,
          `/files/${encodeURIComponent(readId)}/export`,
          { mimeType: exportAs },
        )
      : await request(connection, `/files/${encodeURIComponent(readId)}`, {
          ...SHARED_DRIVES,
          alt: "media",
        });
    if (!content.ok) return failure(content.message);
    const { text, cut } = await readOpening(content.response);
    return asResult(`${file.name ?? fileId}\n\n${text}`, cut);
  }
  return failure(
    `${toolName} is not a tool this connector implements. The stored tool list is out of date; refresh it on the ${appsPage()} page.`,
  );
}
