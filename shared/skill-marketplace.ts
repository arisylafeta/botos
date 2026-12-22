/**
 * Curated Skill Marketplace catalog & packs.
 *
 * Pure instructions only: concise Supabots adaptations linking to live-verified upstream GitHub
 * skill repositories, static-scanned in CI (`shared/skill-scanner.test.ts`) with zero blocks and
 * zero warnings.
 */

export const SKILL_MARKETPLACE_CATEGORIES = [
  "Supabase",
  "Anthropic",
  "Vercel",
] as const;

export type SkillMarketplaceCategory =
  (typeof SKILL_MARKETPLACE_CATEGORIES)[number];

export type SkillMarketplaceVendor =
  | "supabase"
  | "anthropic"
  | "vercel"
  | "supabots";

export type SkillMarketplaceIcon =
  | "database"
  | "sparkles"
  | "palette"
  | "plug"
  | "file-text"
  | "code"
  | "rocket"
  | "layers"
  | "gauge"
  | "megaphone"
  | "compass";

export type SkillMarketplacePack = {
  id: string;
  title: string;
  summary: string;
  category: SkillMarketplaceCategory;
  vendor: SkillMarketplaceVendor;
  icon: SkillMarketplaceIcon;
  accentColor: string;
  skillSlugs: string[];
};

export type SkillMarketplaceEntry = {
  slug: string;
  title: string;
  summary: string;
  category: SkillMarketplaceCategory;
  vendor: SkillMarketplaceVendor;
  icon: SkillMarketplaceIcon;
  accentColor: string;
  packId: string;
  author: string;
  githubUrl: string;
  recommendedTools?: string[];
  instructions: string;
};

const SUPABASE_SKILLS_BASE_URL =
  "https://github.com/supabase/agent-skills/tree/main/skills";
const ANTHROPIC_SKILLS_BASE_URL =
  "https://github.com/anthropics/skills/tree/main/skills";
const VERCEL_SKILLS_BASE_URL =
  "https://github.com/vercel-labs/agent-skills/tree/main/skills";

export const SKILL_MARKETPLACE_PACKS: readonly SkillMarketplacePack[] = [
  {
    id: "supabase-stack",
    title: "Supabase Stack",
    summary:
      "Design resilient Postgres schemas, tune indexes and RLS policies, and ship cleanly across the Supabase platform.",
    category: "Supabase",
    vendor: "supabase",
    icon: "database",
    accentColor: "#3ECF8E",
    skillSlugs: ["supabase-postgres-best-practices", "supabase"],
  },
  {
    id: "anthropic-craft-docs",
    title: "Anthropic Craft & Docs",
    summary:
      "Craft distinctive interfaces, cohesive brand visuals, collaborative specs, internal comms, and polished PDF/Word deliverables.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "sparkles",
    accentColor: "#D97757",
    skillSlugs: [
      "frontend-design",
      "brand-guidelines",
      "canvas-design",
      "doc-coauthoring",
      "internal-comms",
      "pdf",
      "docx",
    ],
  },
  {
    id: "anthropic-mcp-api",
    title: "Anthropic MCP & API",
    summary:
      "Build production-grade MCP servers and reliable Claude API integrations with tool use, structured outputs, and prompt caching.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "plug",
    accentColor: "#8B5CF6",
    skillSlugs: ["mcp-builder", "claude-api"],
  },
  {
    id: "vercel-frontend-ship",
    title: "Vercel Frontend & Ship",
    summary:
      "Audit React performance, web design quality, scalable component composition, Core Web Vitals, and zero-downtime Vercel deploys.",
    category: "Vercel",
    vendor: "vercel",
    icon: "rocket",
    accentColor: "#18181B",
    skillSlugs: [
      "react-best-practices",
      "web-design-guidelines",
      "deploy-to-vercel",
      "composition-patterns",
      "vercel-optimize",
    ],
  },
];

export const SKILL_MARKETPLACE_SKILLS: readonly SkillMarketplaceEntry[] = [
  // --- Supabase Official Skills ---
  {
    slug: "supabase-postgres-best-practices",
    title: "Supabase Postgres Best Practices",
    summary:
      "Optimize Postgres queries, indexing, Row Level Security policies, connection pooling, and safe zero-downtime schema migrations.",
    category: "Supabase",
    vendor: "supabase",
    icon: "database",
    accentColor: "#3ECF8E",
    packId: "supabase-stack",
    author: "Supabots (adapted from Supabase)",
    githubUrl: `${SUPABASE_SKILLS_BASE_URL}/supabase-postgres-best-practices`,
    recommendedTools: ["web_search"],
    instructions: `# Supabase Postgres Best Practices

When designing, reviewing, or optimizing PostgreSQL schemas and queries on Supabase:

1. **Query & Index Discipline:**
   - Add B-tree indexes on columns used in \`WHERE\`, \`JOIN\`, and \`ORDER BY\` clauses, especially foreign keys and tenant/user scoping columns.
   - Use composite indexes ordered by equality columns first and range/sort columns last; use partial indexes when filtering on a small active subset.
   - Verify expensive queries with \`EXPLAIN (ANALYZE, BUFFERS)\` before guessing at bottlenecks.
2. **Row Level Security (RLS) Performance & Safety:**
   - Enable RLS on every public-facing table and write explicit policies per operation (\`SELECT\`, \`INSERT\`, \`UPDATE\`, \`DELETE\`).
   - Wrap \`auth.uid()\` inside a scalar subquery (\`(SELECT auth.uid())\`) so Postgres evaluates it once per statement instead of per row.
   - Always index columns referenced inside RLS policy predicates.
3. **Connections & Transactions:**
   - Route serverless and edge workloads through transaction-mode pooling; keep transactions short and never hold open locks across network calls.
   - Prefer keyset/cursor pagination over large \`OFFSET\` queries on growing tables.
4. **Safe Migrations:**
   - Add nullable columns first, backfill in bounded batches, and create indexes with \`CONCURRENTLY\` to avoid table lock stalls.`,
  },
  {
    slug: "supabase",
    title: "Supabase Platform Guide",
    summary:
      "Build full-stack apps cleanly with Supabase Auth, Storage, Edge Functions, Realtime, and typed Postgres client workflows.",
    category: "Supabase",
    vendor: "supabase",
    icon: "layers",
    accentColor: "#3ECF8E",
    packId: "supabase-stack",
    author: "Supabots (adapted from Supabase)",
    githubUrl: `${SUPABASE_SKILLS_BASE_URL}/supabase`,
    recommendedTools: ["web_search"],
    instructions: `# Supabase Platform Guide

When building or troubleshooting applications on Supabase:

1. **Client & Key Hygiene:**
   - Use the publishable/anon key in browsers and enforce every access boundary through RLS policies rather than client-side checks.
   - Keep service-role credentials strictly on trusted server runtimes and Edge Functions.
2. **Auth & Session Flows:**
   - Prefer PKCE flows for web and native clients, validate users server-side with \`getUser()\` rather than trusting unverified cookie claims, and handle token refresh cleanly.
3. **Storage & Edge Functions:**
   - Scope Storage buckets with explicit RLS policies on \`storage.objects\`, use signed URLs for private assets, and keep Edge Functions focused with explicit timeouts and structured JSON errors.
4. **Local Development & Types:**
   - Manage every schema change via versioned migrations, regenerate TypeScript database types after schema edits, and test RLS behavior across both authenticated and anonymous roles.`,
  },

  // --- Anthropic Official Skills ---
  {
    slug: "frontend-design",
    title: "Frontend Design",
    summary:
      "Create distinctive, production-grade web interfaces with intentional typography, cohesive color systems, and crisp spatial hierarchy.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "palette",
    accentColor: "#D97757",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/frontend-design`,
    instructions: `# Frontend Design

When designing or building web interfaces, components, or landing pages:

1. **Commit to a clear aesthetic direction first:** Establish purpose, visual tone, typography pairing, and layout rhythm before writing markup. Avoid generic boilerplate layouts and muddy purple-on-white defaults.
2. **Typography & Visual Hierarchy:**
   - Pair an expressive display font with a legible body font; control line height, tracking, and tabular numerals intentionally.
   - Lead every screen with one unmistakable focal point rather than competing cards of equal weight.
3. **Color, Contrast & Surfaces:**
   - Use a disciplined neutral surface palette anchored by purposeful accent colors with WCAG-compliant contrast across light and dark modes.
   - Keep borders, shadows, and corner radii consistent across nested containers.
4. **Interaction & Responsive Craft:**
   - Design real hover, focus-visible, active, loading, and empty states.
   - Verify spacing and ergonomics cleanly at both desktop and mobile viewports.`,
  },
  {
    slug: "mcp-builder",
    title: "MCP Server Builder",
    summary:
      "Design and implement clean Model Context Protocol servers with ergonomic tool schemas, pagination, actionable errors, and evaluations.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "plug",
    accentColor: "#8B5CF6",
    packId: "anthropic-mcp-api",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/mcp-builder`,
    recommendedTools: ["web_search"],
    instructions: `# MCP Server Builder

When designing or implementing a Model Context Protocol (MCP) server:

1. **Design Agent-Centric Tools:**
   - Group related operations into high-value workflow tools rather than mirroring every raw REST endpoint 1:1.
   - Write clear tool descriptions explaining *when* to call the tool, required constraints, and what the response contains.
2. **Strict Input Schemas & Annotations:**
   - Validate all arguments with strict schemas, sensible defaults, and clear parameter descriptions.
   - Mark read-only, destructive, and idempotent tool annotations accurately so clients can apply appropriate confirmations.
3. **Context-Friendly Responses:**
   - Return concise, structured data with pagination cursors and truncation hints so tool outputs do not flood the model context window.
   - Return actionable error messages that tell the agent how to recover (for example, valid parameter values or next steps).
4. **Transport & Verification:**
   - Support Streamable HTTP for remote servers and stdio for local tools, and verify every tool with end-to-end evaluation prompts.`,
  },
  {
    slug: "brand-guidelines",
    title: "Brand Guidelines",
    summary:
      "Apply consistent visual identity, typography hierarchy, color usage ratios, and tone of voice across decks, pages, and assets.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "compass",
    accentColor: "#FF4522",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/brand-guidelines`,
    instructions: `# Brand Guidelines

When styling documents, presentations, web pages, or marketing assets to match a brand system:

1. **Lock Core Tokens First:** Identify and preserve exact primary, secondary, neutral, and semantic accent hex values plus heading and body font stacks.
2. **Enforce Usage Hierarchy:**
   - Reserve primary brand accents for focal actions, badges, and key visual anchors rather than saturating entire backgrounds.
   - Maintain crisp readability by pairing dark ink on light surfaces and high-contrast light ink on dark surfaces.
3. **Consistent Layout & Imagery:**
   - Use unified spacing scales, corner radii, and icon stroke weights across every slide or section.
   - Match photography and illustration style consistently across assets.
4. **Voice & Copy Alignment:** Keep headlines direct, jargon-free, and consistent with the brand's established tone before finalizing.`,
  },
  {
    slug: "canvas-design",
    title: "Canvas & Visual Design",
    summary:
      "Art-direct posters, diagrams, social visuals, and editorial layouts with balanced grid composition, breathing room, and crisp typography.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "sparkles",
    accentColor: "#F59E0B",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/canvas-design`,
    recommendedTools: ["generate_image"],
    instructions: `# Canvas & Visual Design

When creating visual compositions, posters, editorial graphics, or structured artwork:

1. **Establish a Visual Philosophy:** Define the central visual metaphor, focal geometry, and mood before placing any elements on the canvas.
2. **Master Composition & Negative Space:**
   - Use an intentional grid with generous margins and breathing room so every element feels placed rather than crowded.
   - Ensure text never collides with edges, shapes, or busy textures.
3. **Typography as Architecture:**
   - Keep copy minimal and high-impact; let scale contrast between headline, label, and caption carry the hierarchy.
4. **Refinement Pass:** Inspect alignment, optical centering, contrast ratios, and color harmony before exporting the final visual.`,
  },
  {
    slug: "doc-coauthoring",
    title: "Doc Co-Authoring",
    summary:
      "Co-author technical specs, proposals, and decision docs through structured context gathering, section-by-section drafting, and reader testing.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "file-text",
    accentColor: "#D97757",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/doc-coauthoring`,
    instructions: `# Doc Co-Authoring

When collaborating with a user to write a proposal, RFC, product spec, or strategy memo:

1. **Stage 1 — Context Gathering:** Clarify the audience, goal, key constraints, and non-goals with a short, focused set of questions before drafting.
2. **Stage 2 — Outline & Iterative Drafting:**
   - Propose a clean section skeleton first and confirm the structure.
   - Draft one section at a time, leaving explicit placeholders for unverified numbers rather than inventing details.
   - Incorporate feedback through targeted edits that sharpen clarity and tighten prose.
3. **Stage 3 — Reader Stress-Test:**
   - Review the complete draft from a cold reader's perspective to spot ambiguous claims, missing tradeoffs, or unanswered executive questions.
   - Deliver a crisp final document ready to share.`,
  },
  {
    slug: "internal-comms",
    title: "Internal Communications",
    summary:
      "Write clear company updates, leadership newsletters, project status reports, and team FAQs tailored to busy internal readers.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "megaphone",
    accentColor: "#2563EB",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/internal-comms`,
    instructions: `# Internal Communications

When drafting status updates, all-hands notes, leadership memos, incident recaps, or internal FAQs:

1. **Lead With the Bottom Line:** Start with a 2-sentence summary stating what happened, why it matters, and what action (if any) readers need to take.
2. **Structure for Fast Scanning:**
   - Use crisp headings, short bullet points, and clear status markers (On Track / At Risk / Blocked) instead of dense walls of text.
   - Highlight concrete milestones, metrics, owners, and target dates explicitly.
3. **Be Honest About Risks & Tradeoffs:** Surface blockers, scope changes, and mitigation plans plainly without corporate fluff.
4. **Close With Next Steps & Contacts:** State exact deadlines, where to ask questions, and who owns follow-ups.`,
  },
  {
    slug: "pdf",
    title: "PDF Document Workflows",
    summary:
      "Extract structured tables and text from PDFs, merge or split packets, fill forms cleanly, and produce print-ready PDF deliverables.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "file-text",
    accentColor: "#D97757",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/pdf`,
    instructions: `# PDF Document Workflows

When reading, analyzing, transforming, or generating PDF documents:

1. **Accurate Extraction:**
   - Preserve headings, table column alignment, footnotes, and page citations when extracting content from multi-page PDFs.
   - Call out scanned pages or low-confidence OCR regions explicitly instead of guessing unreadable values.
2. **Clean Generation & Layout:**
   - Use generous page margins, clear typographic hierarchy, consistent headers/footers, and avoid orphaned headings or split table rows across page breaks.
3. **Form Filling & Packet Assembly:**
   - Verify field names, formatting constraints (dates, currency, checkboxes), and page order when merging or filling PDF packets.
4. **Visual Verification:** Inspect rendered page layout for clipping, overflow, or broken wrapping before delivering the final file.`,
  },
  {
    slug: "docx",
    title: "Word Document (.docx) Craft",
    summary:
      "Author, edit, and review polished Word documents with clean styles, structured tables, tracked changes, and executive formatting.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "file-text",
    accentColor: "#2563EB",
    packId: "anthropic-craft-docs",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/docx`,
    instructions: `# Word Document (.docx) Craft

When creating, editing, or reviewing Microsoft Word (.docx) documents:

1. **Semantic Styles Over Ad-Hoc Formatting:** Use proper Heading levels, body styles, numbered lists, and table styles so navigation panes and tables of contents stay intact.
2. **Clean Document Structure:**
   - Set consistent page size, margins, column widths, and header/footer pagination.
   - Format tables with clear header rows, readable cell padding, and explicit column alignment.
3. **Safe Editing & Redlines:**
   - When revising an existing contract, memo, or proposal, preserve original numbering, styles, and tracked changes/comments so reviewers can inspect every edit cleanly.
4. **Final Quality Check:** Verify cross-references, page breaks, and visual appearance before sharing.`,
  },
  {
    slug: "claude-api",
    title: "Claude API Engineering",
    summary:
      "Build reliable Claude API applications with streaming, tool use, structured JSON outputs, prompt caching, and resilient error handling.",
    category: "Anthropic",
    vendor: "anthropic",
    icon: "code",
    accentColor: "#8B5CF6",
    packId: "anthropic-mcp-api",
    author: "Supabots (adapted from Anthropic)",
    githubUrl: `${ANTHROPIC_SKILLS_BASE_URL}/claude-api`,
    recommendedTools: ["web_search"],
    instructions: `# Claude API Engineering

When building or reviewing applications that integrate with the Claude Messages API:

1. **Model & Request Hygiene:**
   - Use current SDK versions, explicit \`max_tokens\`, clear system prompts, and streaming for long-running or interactive responses.
   - Keep API keys strictly server-side via environment variables.
2. **Tool Use & Structured Outputs:**
   - Define concise, unambiguous tool JSON schemas and validate tool arguments before executing side effects.
   - Return structured \`tool_result\` blocks with \`is_error: true\` on recoverable tool failures so the model can self-correct.
3. **Latency & Cost Efficiency:**
   - Structure prompts with stable prefixes (system instructions, tool definitions, reference docs) first so prompt caching hits reliably.
   - Use batch processing for high-volume asynchronous workloads.
4. **Resilience:** Implement exponential backoff with jitter on 429/5xx responses and log request IDs for debugging.`,
  },

  // --- Vercel Labs Official Skills ---
  {
    slug: "react-best-practices",
    title: "React & Next.js Best Practices",
    summary:
      "Eliminate async waterfalls, shrink client bundles, optimize server/client boundaries, and prevent unnecessary React re-renders.",
    category: "Vercel",
    vendor: "vercel",
    icon: "code",
    accentColor: "#18181B",
    packId: "vercel-frontend-ship",
    author: "Supabots (adapted from Vercel Labs)",
    githubUrl: `${VERCEL_SKILLS_BASE_URL}/react-best-practices`,
    instructions: `# React & Next.js Best Practices

When writing or reviewing React and Next.js applications, prioritize optimizations by impact:

1. **Eliminate Async Waterfalls (Highest Impact):**
   - Start independent promises immediately and await them together with \`Promise.all()\`.
   - Defer \`await\` into branches that actually need the result and use Suspense boundaries to stream slow subtrees.
2. **Minimize Client Bundle Size:**
   - Keep heavy parsing, formatting, and data-fetching logic in Server Components; mark \`"use client"\` only on interactive leaf boundaries.
   - Avoid barrel-file re-export traps and dynamically import heavy non-critical editors or charts.
3. **Prevent Wasteful Re-Renders:**
   - Derive computed values during render instead of synchronizing state via \`useEffect\`.
   - Keep state localized near where it is consumed, pass primitive props where practical, and use functional state updates (\`setState(prev => ...)\`).
4. **Data Fetching & Caching:** Deduplicate concurrent reads, avoid serializing oversized server payloads to client props, and keep loading transitions non-blocking with \`startTransition\`.`,
  },
  {
    slug: "web-design-guidelines",
    title: "Web Design & Accessibility Audit",
    summary:
      "Audit live web interfaces for accessibility, keyboard navigation, form ergonomics, typography polish, and responsive layout integrity.",
    category: "Vercel",
    vendor: "vercel",
    icon: "compass",
    accentColor: "#2563EB",
    packId: "vercel-frontend-ship",
    author: "Supabots (adapted from Vercel Labs)",
    githubUrl: `${VERCEL_SKILLS_BASE_URL}/web-design-guidelines`,
    recommendedTools: ["web_fetch"],
    instructions: `# Web Design & Accessibility Audit

When auditing or refining a web UI for usability, accessibility, and craft:

1. **Keyboard & Screen Reader Accessibility:**
   - Ensure every interactive control uses native \`<button>\` or \`<a>\` semantics, visible focus rings (\`focus-visible\`), and accessible names on icon-only buttons.
   - Verify logical tab order, Escape dismissal on dialogs/popovers, and proper heading hierarchy.
2. **Forms & Inputs:**
   - Pair every input with a visible label, appropriate \`type\`/\`autocomplete\` attributes, inline validation near the field, and disabled/loading states that prevent duplicate submits.
3. **Typography & Layout Stability:**
   - Use \`tabular-nums\` for dynamic counts/metrics, reserve explicit image dimensions to eliminate layout shift, and handle long strings cleanly with wrapping or truncation.
4. **Motion & Touch:** Respect \`prefers-reduced-motion\`, keep touch targets comfortable (>= 40px), and ensure feedback stays immediate on every click or tap.`,
  },
  {
    slug: "deploy-to-vercel",
    title: "Deploy to Vercel",
    summary:
      "Prepare, configure, and ship web apps and APIs to Vercel with clean build settings, preview deployments, and environment safety.",
    category: "Vercel",
    vendor: "vercel",
    icon: "rocket",
    accentColor: "#18181B",
    packId: "vercel-frontend-ship",
    author: "Supabots (adapted from Vercel Labs)",
    githubUrl: `${VERCEL_SKILLS_BASE_URL}/deploy-to-vercel`,
    instructions: `# Deploy to Vercel

When preparing or shipping an application to Vercel:

1. **Verify Local Build First:** Confirm framework detection, build command, output directory, and Node/Bun runtime version match production requirements cleanly.
2. **Environment & Secret Hygiene:**
   - Separate Preview and Production environment variables and never expose private secrets through public client prefixes (\`NEXT_PUBLIC_\` / \`VITE_\`).
   - Document required variables clearly in \`.env.example\`.
3. **Routing, Caching & Functions:**
   - Configure clean redirects, rewrites, security headers, and explicit cache headers for static assets vs. dynamic API routes.
   - Keep serverless functions lean with appropriate timeouts and region placement close to the database.
4. **Ship & Verify:** Validate on a Preview deployment URL first (checking console, network responses, and critical user flows) before promoting to Production.`,
  },
  {
    slug: "composition-patterns",
    title: "React Composition Patterns",
    summary:
      "Replace brittle boolean-prop components with clean compound components, explicit variants, and maintainable React state architectures.",
    category: "Vercel",
    vendor: "vercel",
    icon: "layers",
    accentColor: "#8B5CF6",
    packId: "vercel-frontend-ship",
    author: "Supabots (adapted from Vercel Labs)",
    githubUrl: `${VERCEL_SKILLS_BASE_URL}/composition-patterns`,
    instructions: `# React Composition Patterns

When designing reusable React components or refactoring overgrown prop APIs:

1. **Avoid Boolean Prop Proliferation:** Replace stacks of mutually exclusive flags (\`isCompact\`, \`hasHeader\`, \`showFooter\`) with explicit component variants or composable children slots.
2. **Use Compound Components:**
   - Group related subcomponents (\`Card\`, \`Card.Header\`, \`Card.Body\`, \`Card.Actions\`) that coordinate shared state through focused Context providers.
   - Let callers arrange layout naturally via \`children\` instead of passing nested render-prop callbacks.
3. **Decouple State From Presentation:**
   - Separate state management hooks/providers from visual primitives so the same behavior can power inline drawers, dialogs, or mobile sheets.
4. **Keep Component APIs Predictable:** Forward native props cleanly, keep default behavior obvious, and prefer small focused primitives over monolithic swiss-army components.`,
  },
  {
    slug: "vercel-optimize",
    title: "Web Performance & Core Web Vitals",
    summary:
      "Diagnose and fix LCP, INP, CLS, font loading, image delivery, and caching bottlenecks for snappy, instant-feeling web apps.",
    category: "Vercel",
    vendor: "vercel",
    icon: "gauge",
    accentColor: "#F59E0B",
    packId: "vercel-frontend-ship",
    author: "Supabots (adapted from Vercel Labs)",
    githubUrl: `${VERCEL_SKILLS_BASE_URL}/vercel-optimize`,
    recommendedTools: ["web_fetch"],
    instructions: `# Web Performance & Core Web Vitals

When profiling or optimizing web application speed and Core Web Vitals:

1. **Largest Contentful Paint (LCP):**
   - Preload hero images with high fetch priority, serve modern compressed formats (AVIF/WebP) at exact display dimensions, and avoid client-side rendering gates above the fold.
2. **Cumulative Layout Shift (CLS):**
   - Reserve explicit \`width\`/\`height\` or \`aspect-ratio\` on images, embeds, and async banners; self-host fonts with \`font-display: swap\` and matched fallback metrics.
3. **Interaction to Next Paint (INP):**
   - Break up long main-thread tasks, keep animations strictly on GPU-composited \`transform\` and \`opacity\`, and avoid expensive synchronous work inside click or input handlers.
4. **Caching & Edge Delivery:** Apply immutable cache headers to hashed static assets, use stale-while-revalidate for semi-static data, and measure before and after every optimization.`,
  },
];

export function findMarketplaceSkill(
  slug: string,
): SkillMarketplaceEntry | undefined {
  return SKILL_MARKETPLACE_SKILLS.find((skill) => skill.slug === slug);
}

export function findMarketplacePack(
  packId: string,
): SkillMarketplacePack | undefined {
  return SKILL_MARKETPLACE_PACKS.find((pack) => pack.id === packId);
}

export function searchSkillMarketplace(input: {
  query?: string;
  category?: string;
  packId?: string;
}): {
  skills: SkillMarketplaceEntry[];
  packs: SkillMarketplacePack[];
} {
  const query = (input.query ?? "").trim().toLowerCase();
  const category = (input.category ?? "").trim().toLowerCase();
  const packId = (input.packId ?? "").trim().toLowerCase();

  const tokens = query ? query.split(/\s+/).filter(Boolean) : [];

  const skills = SKILL_MARKETPLACE_SKILLS.filter((skill) => {
    if (category && skill.category.toLowerCase() !== category) return false;
    if (packId && skill.packId.toLowerCase() !== packId) return false;
    if (tokens.length === 0) return true;
    const haystack = [
      skill.slug,
      skill.title,
      skill.summary,
      skill.category,
      skill.vendor,
      skill.author,
      skill.packId,
      ...(skill.recommendedTools ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });

  const matchingPackIds = new Set(skills.map((s) => s.packId));

  const packs = SKILL_MARKETPLACE_PACKS.filter((pack) => {
    if (category && pack.category.toLowerCase() !== category) return false;
    if (packId && pack.id.toLowerCase() !== packId) return false;
    if (tokens.length === 0) return true;
    if (matchingPackIds.has(pack.id)) return true;
    const haystack = [
      pack.id,
      pack.title,
      pack.summary,
      pack.category,
      pack.vendor,
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });

  return { skills, packs };
}
