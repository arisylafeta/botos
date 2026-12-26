import path from "node:path";
import ts from "typescript";
import type {
  ParsedProdFile,
  ProdSourceFile,
  TypeEscapeBreakdown,
} from "./types";

/**
 * Matches SSRF IP-range guard helper function definitions such as
 * `isPrivateIp`, `isPrivateIpv4`, `isPrivateIpv6`, `isBlockedIp`, etc.
 */
const SSRF_HELPER_NAME_RE =
  /^(?:is|check)(?:Private|Blocked|Disallowed|Internal|Reserved|Loopback|LinkLocal)(?:Network)?(?:Ip|Ipv4|Ipv6|IpAddress|HostIp|Address)$/i;

/**
 * Matches exported tool-factory builders across `server/src/**`
 * (e.g. `createActionCardTools`, `createDelegateSubagentTool`, `createHeadlessComputerTools`).
 */
const TOOL_FACTORY_FN_RE =
  /^(?:create|build|make)[A-Z][A-Za-z0-9]*Tools?(?:For[A-Z][A-Za-z0-9]*)?$/;

const TOOL_PROVIDER_RETURN_RE =
  /\b(?:GrantedTool|HeadlessTool|PiRuntimeTool|AgentTool|ResolvedBackgroundAgentTools)\b/;

const TOOL_HELPER_EXCLUSION_RE =
  /^(?:is|has|holds|filter|rank|fit|plan|parse|sanitize|verify)/;

export const UPFRONT_TOOL_BUILDERS_RULES: readonly string[] = [
  '1. Any `defineTool({ ... })` call in non-test `server/src/**/*.ts` not marked `deferred: true` or `tier|exposure|loadMode: "deferred"`.',
  "2. Any exported `create*/build*/make*Tool[s][For*]` factory function in non-test `server/src/**/*.ts`.",
  "3. Any exported `*Tool`/`*Tools` provider function in `server/src/runtime/`, `server/src/tools/`, or `*tool*.ts` whose return type references `GrantedTool | HeadlessTool | PiRuntimeTool | AgentTool | ResolvedBackgroundAgentTools` (excluding pure predicates/filters).",
];

function countTsIgnoreInComments(sf: ts.SourceFile): number {
  const text = sf.text;
  if (!text.includes("@ts-ignore")) return 0;
  let count = 0;

  const walk = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.JsxText) return;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      const start = node.getStart(sf, false);
      if (start > node.pos) {
        const trivia = text.slice(node.pos, start);
        const matches = trivia.match(/@ts-ignore\b/g);
        if (matches) count += matches.length;
      }
      return;
    }
    for (const child of children) {
      walk(child);
    }
  };

  walk(sf);
  return count;
}

function isDeferredDefineToolCall(node: ts.CallExpression): boolean {
  const arg0 = node.arguments[0];
  if (!arg0 || !ts.isObjectLiteralExpression(arg0)) return false;
  for (const prop of arg0.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
    const key = prop.name.text;
    if (
      key === "deferred" &&
      prop.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) {
      return true;
    }
    if (
      (key === "tier" || key === "exposure" || key === "loadMode") &&
      ts.isStringLiteral(prop.initializer) &&
      prop.initializer.text === "deferred"
    ) {
      return true;
    }
  }
  return false;
}

function extractDefineToolName(node: ts.CallExpression): string {
  const arg0 = node.arguments[0];
  if (!arg0 || !ts.isObjectLiteralExpression(arg0)) return "<anonymous>";
  for (const prop of arg0.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "name" &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text;
    }
  }
  return "<anonymous>";
}

function hasExportModifier(stmt: ts.Statement): boolean {
  if (!ts.canHaveModifiers(stmt)) return false;
  const modifiers = ts.getModifiers(stmt);
  if (!modifiers) return false;
  return modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function unwrapParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

export function parseProdFile(source: ProdSourceFile): ParsedProdFile {
  const scriptKind = source.file.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    source.file,
    source.text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const imports: string[] = [];
  let explicitAny = 0;
  let asAny = 0;
  let asNever = 0;
  let asUnknownAs = 0;
  let hasSsrfHelper = false;
  const toolBuilders: string[] = [];

  const isServerSrc = source.file.startsWith("server/src/");
  const relFromServer = isServerSrc
    ? source.file.slice("server/src/".length)
    : "";
  const isToolFile =
    isServerSrc &&
    (relFromServer.startsWith("runtime/") ||
      relFromServer.startsWith("tools/") ||
      /tool/i.test(path.posix.basename(relFromServer)));

  const visit = (node: ts.Node): void => {
    // 1. Imports / exports / dynamic imports / import types
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const arg = node.arguments[0];
      if (
        arg &&
        (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
      ) {
        imports.push(arg.text);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      imports.push(node.argument.literal.text);
    } else if (
      ts.isExternalModuleReference(node) &&
      ts.isStringLiteral(node.expression)
    ) {
      imports.push(node.expression.text);
    }

    // 2. Type safety escapes (AST-only, immune to comments and strings)
    if (ts.isAsExpression(node)) {
      if (node.type.kind === ts.SyntaxKind.AnyKeyword) {
        asAny++;
      } else if (node.type.kind === ts.SyntaxKind.NeverKeyword) {
        asNever++;
      } else {
        const inner = unwrapParens(node.expression);
        if (
          ts.isAsExpression(inner) &&
          inner.type.kind === ts.SyntaxKind.UnknownKeyword
        ) {
          asUnknownAs++;
        }
      }
    } else if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const parentIsAsAny =
        ts.isAsExpression(node.parent) && node.parent.type === node;
      if (!parentIsAsAny) {
        explicitAny++;
      }
    }

    // 3. Server-only scans: duplicate SSRF helpers + defineTool(...) calls
    if (isServerSrc) {
      if (!hasSsrfHelper) {
        if (
          ts.isFunctionDeclaration(node) &&
          node.name &&
          SSRF_HELPER_NAME_RE.test(node.name.text)
        ) {
          hasSsrfHelper = true;
        } else if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          SSRF_HELPER_NAME_RE.test(node.name.text) &&
          node.initializer &&
          (ts.isArrowFunction(node.initializer) ||
            ts.isFunctionExpression(node.initializer))
        ) {
          hasSsrfHelper = true;
        } else if (
          ts.isMethodDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          SSRF_HELPER_NAME_RE.test(node.name.text)
        ) {
          hasSsrfHelper = true;
        }
      }

      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "defineTool" &&
        !isDeferredDefineToolCall(node)
      ) {
        toolBuilders.push(
          `${source.file}:defineTool(${extractDefineToolName(node)})`,
        );
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  // 4. Exported tool builder functions in server/src/**
  if (isServerSrc) {
    for (const stmt of sf.statements) {
      if (!hasExportModifier(stmt)) continue;
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        const fnName = stmt.name.text;
        const retText = stmt.type ? stmt.type.getText(sf) : "";
        const isFactory = TOOL_FACTORY_FN_RE.test(fnName);
        const isNamedProvider =
          isToolFile &&
          /(?:Tool|Tools)$/.test(fnName) &&
          !TOOL_HELPER_EXCLUSION_RE.test(fnName) &&
          TOOL_PROVIDER_RETURN_RE.test(retText);
        if (isFactory || isNamedProvider) {
          toolBuilders.push(`${source.file}:${fnName}`);
        }
      }
    }
  }

  const tsIgnore = countTsIgnoreInComments(sf);
  const typeEscapes: TypeEscapeBreakdown & { readonly total: number } = {
    explicitAny,
    asAny,
    asNever,
    asUnknownAs,
    tsIgnore,
    total: explicitAny + asAny + asNever + asUnknownAs + tsIgnore,
  };

  toolBuilders.sort((a, b) => a.localeCompare(b));

  return {
    ...source,
    imports,
    typeEscapes,
    hasSsrfHelper,
    toolBuilders,
  };
}
