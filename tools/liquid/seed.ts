// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright and untyped API JSON
// biome-ignore-all lint/style/noNonNullAssertion: preview-only dev tooling
/**
 * Demo data for a liquid UI preview area (preview only, never production).
 *   DATABASE_URL=postgres://openbot:openbot@127.0.0.1:4320/openbot_a \
 *   OPENBOT_BASE_URL=http://127.0.0.1:4421 bun tools/liquid/seed.ts
 * Refuses unless the database is the liquid-preview Postgres (127.0.0.1:4320, database openbot or
 * openbot_*) and the server is on loopback. Uses the HTTP API (single-user mode, the dev admin) where
 * a create route exists, and SQL for what has none: chat history (intelligence-lite messages), group
 * messages, other people, approval requests and a few audit rows. Idempotent: skips if seeded.
 */
import { SQL } from "bun";

const databaseUrl = process.env.DATABASE_URL ?? "";
const base = (process.env.OPENBOT_BASE_URL ?? "").replace(/\/$/, "");
const db = new URL(databaseUrl);
const dbName = db.pathname.slice(1);
if (
  db.hostname !== "127.0.0.1" ||
  db.port !== "4320" ||
  !/^openbot(_[a-z0-9]+)?$/.test(dbName)
) {
  console.error(
    "seed: refusing, DATABASE_URL is not the liquid-preview database",
  );
  process.exit(1);
}
const baseUrl = new URL(base);
if (!["127.0.0.1", "localhost", "[::1]"].includes(baseUrl.hostname)) {
  console.error("seed: refusing, OPENBOT_BASE_URL is not loopback");
  process.exit(1);
}

const sql = new SQL(databaseUrl);
const OWNER = "dev-local-user";
const MARKER = "Ledger";

async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: base },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `${method} ${path} -> ${response.status} ${text.slice(0, 300)}`,
    );
  return text ? JSON.parse(text) : ({} as T);
}
async function tryApi(
  label: string,
  method: string,
  path: string,
  body?: unknown,
) {
  try {
    return await api(method, path, body);
  } catch (error) {
    console.warn(`seed: skipped ${label}: ${(error as Error).message}`);
    return null;
  }
}

// ---------- Connections ----------
// The API only accepts public https MCP servers and would reach out to them, so these rows go in
// by SQL with reserved .invalid hosts and a tool list already filled in: nothing is ever contacted.
const connections = [
  {
    id: "acme-crm",
    title: "Acme CRM",
    vendor: "Acme",
    url: "https://crm.acme.invalid/mcp",
    tools: [
      ["search_accounts", "Find customer accounts", false],
      ["update_opportunity", "Change an opportunity's stage", false],
    ],
  },
  {
    id: "team-wiki",
    title: "Team wiki",
    vendor: "Acme",
    url: "https://wiki.acme.invalid/mcp",
    tools: [
      ["search_pages", "Search the wiki", false],
      ["edit_page", "Edit a wiki page", false],
    ],
  },
  {
    id: "billing",
    title: "Billing",
    vendor: "Acme",
    url: "https://billing.acme.invalid/mcp",
    tools: [
      ["list_invoices", "List invoices", false],
      ["void_invoice", "Void an invoice", true],
    ],
  },
] as const;
for (const c of connections) {
  const added =
    await sql`insert into mcp_servers (id, title, vendor, url, provenance, added_by, tools_refreshed_at, listing_revision)
    values (${c.id}, ${c.title}, ${c.vendor}, ${c.url}, 'custom', ${OWNER}, now(), 1) on conflict (id) do nothing returning id`;
  if (added.length === 0) continue;
  for (const [name, description, destructive] of c.tools) {
    await sql`insert into mcp_tools (server_id, name, description, destructive) values (${c.id}, ${name}, ${description}, ${destructive})`;
  }
}

const existing = await sql`select 1 from agents where name = ${MARKER} limit 1`;
if (existing.length > 0) {
  console.log("seed: already seeded (Bot 'Ledger' exists), nothing more to do");
  process.exit(0);
}

await tryApi("onboarding", "POST", "/api/me/onboarding", { completed: true });

// ---------- Bots ----------
const botSpecs = [
  {
    key: "atlas",
    name: "Atlas",
    title: "Research analyst",
    seed: "atlas-violet",
    role: "Digs through reports, the web and our docs to answer research questions with sources.",
  },
  {
    key: "ledger",
    name: MARKER,
    title: "Finance operations",
    seed: "ledger-emerald",
    role: "Reconciles invoices, chases overdue payments and prepares the monthly close.",
  },
  {
    key: "nova",
    name: "Nova",
    title: "Marketing writer",
    seed: "nova-sunset",
    role: "Drafts launch posts, newsletters and landing page copy in our voice.",
  },
  {
    key: "sentinel",
    name: "Sentinel",
    title: "Security reviewer",
    seed: "sentinel-slate",
    role: "Reviews access requests and flags risky changes before they ship.",
  },
  {
    key: "harbor",
    name: "Harbor",
    title: "Customer support",
    seed: "harbor-ocean",
    role: "Answers customer tickets, escalates bugs and keeps the help centre current.",
  },
  {
    key: "pulse",
    name: "Pulse",
    title: "Engineering on-call",
    seed: "pulse-coral",
    role: "Watches deploys and alerts, summarises incidents and opens follow-up issues.",
  },
];
const bots: Record<string, string> = {};
for (const spec of botSpecs) {
  const { agent } = await api("POST", "/api/agents", {
    name: spec.name,
    title: spec.title,
    roleDescription: spec.role,
    visibility: "public",
    instructions: `You are ${spec.name}. Be brief and concrete.`,
  });
  bots[spec.key] = agent.id;
  await sql`update agent_profiles set avatar_seed = ${spec.seed} where agent_id = ${agent.id}`;
}
console.log(`seed: ${botSpecs.length} Bots`);

// ---------- People ----------
const people = [
  ["maya-chen", "maya.chen@acme.test", "Maya Chen"],
  ["jonas-weber", "jonas.weber@acme.test", "Jonas Weber"],
  ["priya-nair", "priya.nair@acme.test", "Priya Nair"],
  ["sam-okafor", "sam.okafor@acme.test", "Sam Okafor"],
  ["lena-novak", "lena.novak@acme.test", "Lena Novak"],
];
for (const [id, email, name] of people) {
  await sql`insert into users (id, email, name, email_verified) values (${`seed-${id}`}, ${email}, ${name}, true) on conflict do nothing`;
}
await sql`update users set name = 'Alex Rivera' where id = ${OWNER}`;
console.log(`seed: ${people.length} people`);

// ---------- Conversations ----------
type Msg = {
  role: "user" | "assistant";
  text: string;
  tools?: { id: string; name: string; args: unknown; result: unknown }[];
};
const minutes = (n: number) => new Date(Date.now() - n * 60_000);

async function conversation(
  botKey: string,
  title: string,
  ageMinutes: number,
  messages: Msg[],
) {
  const { channel } = await api("POST", "/api/channels", {
    agentIds: [bots[botKey]],
  });
  const threadId: string = channel.threadId;
  const at = minutes(ageMinutes);
  await sql`insert into intelligence_lite.threads (id, user_id, agent_id, name, created_at, updated_at, last_run_at)
    values (${threadId}, ${OWNER}, ${bots[botKey]}, ${title}, ${at}, ${at}, ${at}) on conflict (id) do nothing`;
  let position = 0;
  let last = "";
  for (const message of messages) {
    if (message.role === "assistant" && message.tools?.length) {
      const calls = message.tools.map((tool) => ({
        id: tool.id,
        name: tool.name,
        args: JSON.stringify(tool.args),
      }));
      await sql`insert into intelligence_lite.messages (thread_id, id, role, content, tool_calls, position)
        values (${threadId}, ${crypto.randomUUID()}, 'assistant', null, ${calls}, ${position++})`;
      for (const tool of message.tools) {
        await sql`insert into intelligence_lite.messages (thread_id, id, role, content, tool_call_id, position)
          values (${threadId}, ${crypto.randomUUID()}, 'tool', ${JSON.stringify(tool.result)}, ${tool.id}, ${position++})`;
      }
    }
    if (message.text) {
      await sql`insert into intelligence_lite.messages (thread_id, id, role, content, position)
        values (${threadId}, ${crypto.randomUUID()}, ${message.role}, ${message.text}, ${position++})`;
      if (message.role === "assistant") last = message.text;
    }
  }
  await sql`update channels set title = ${title}, opening = ${messages[0]?.text ?? null},
    last_message = ${last.slice(0, 280)}, last_message_at = ${at}, last_message_agent_id = ${bots[botKey]},
    summary = ${title}, summary_at = ${at}, updated_at = ${at}
    where id = ${channel.id}`;
  return { channelId: channel.id as string, threadId };
}

const research = await conversation("atlas", "Competitor pricing scan", 25, [
  {
    role: "user",
    text: "Can you compare how the three main competitors price their team plans?",
  },
  {
    role: "assistant",
    text: "",
    tools: [
      {
        id: "call_search_1",
        name: "web_search",
        args: { query: "team plan pricing per seat 2026" },
        result: {
          results: [
            {
              title: "Pricing — Northwind",
              url: "https://northwind.example/pricing",
            },
            { title: "Plans — Contoso", url: "https://contoso.example/plans" },
          ],
        },
      },
      {
        id: "call_read_1",
        name: "read_document",
        args: { name: "Q3 pricing review.pdf" },
        result: {
          pages: 12,
          summary: "Our team plan is $24/seat with a 5 seat minimum.",
        },
      },
    ],
  },
  {
    role: "assistant",
    text: "Here is the comparison:\n\n| Vendor | Team plan | Minimum |\n|---|---|---|\n| **Us** | $24 / seat | 5 seats |\n| Northwind | $29 / seat | 3 seats |\n| Contoso | $19 / seat | 10 seats |\n\nContoso is cheapest per seat but needs twice our minimum. Want me to draft a one-page summary for the pricing review?",
  },
  { role: "user", text: "Yes please, keep it to half a page." },
  {
    role: "assistant",
    text: "Done. I've put the summary in a doc called *Team plan pricing, December* and shared it with Maya and Jonas.",
  },
]);

const finance = await conversation("ledger", "November close", 70, [
  { role: "user", text: "Which invoices are still overdue for November?" },
  {
    role: "assistant",
    text: "",
    tools: [
      {
        id: "call_inv_1",
        name: "list_invoices",
        args: { status: "overdue", month: "2026-11" },
        result: {
          invoices: [
            { customer: "Globex", amount: 4200, daysLate: 12 },
            { customer: "Initech", amount: 1850, daysLate: 5 },
          ],
        },
      },
    ],
  },
  {
    role: "assistant",
    text: "Two invoices are overdue:\n\n- **Globex**, $4,200, 12 days late\n- **Initech**, $1,850, 5 days late\n\nShall I send Globex a reminder email?",
  },
  { role: "user", text: "Yes, send the reminder to Globex." },
  {
    role: "assistant",
    text: "",
    tools: [
      {
        id: "call_mail_1",
        name: "send_email",
        args: {
          to: "ap@globex.example",
          subject: "Invoice INV-1042 is overdue",
        },
        result: { status: "waiting_for_approval" },
      },
    ],
  },
  {
    role: "assistant",
    text: "I've drafted the reminder. It needs your approval before it goes out.",
  },
]);

const launch = await conversation("nova", "Launch post for v2", 180, [
  {
    role: "user",
    text: "Draft a short launch post for the v2 release. Main points: faster sync, offline mode, new mobile app.",
  },
  {
    role: "assistant",
    text: "**OpenBot v2 is here.**\n\nSync is now up to 3x faster, your work keeps going offline, and the new mobile app puts every Bot in your pocket.\n\nWant a longer version for the blog as well?",
  },
  { role: "user", text: "Make it a bit warmer." },
  {
    role: "assistant",
    text: "**Say hello to OpenBot v2.** We listened: sync is quicker, offline just works, and your Bots now come with you on the new mobile app. Thank you for every bit of feedback that got us here.",
  },
]);

const incident = await conversation("pulse", "Checkout latency alert", 400, [
  { role: "user", text: "What happened with checkout last night?" },
  {
    role: "assistant",
    text: "",
    tools: [
      {
        id: "call_logs_1",
        name: "query_logs",
        args: { service: "checkout", window: "22:00-23:30" },
        result: { p95_ms: 2400, errors: 37, deploy: "checkout@4f2a1c" },
      },
    ],
  },
  {
    role: "assistant",
    text: "Latency on checkout rose to a p95 of 2.4s between 22:10 and 22:45, right after deploy `4f2a1c`. 37 requests failed. The deploy was rolled back at 22:44 and latency recovered. I've opened a follow-up issue to add a load test for the new cart query.",
  },
]);

await conversation("harbor", "Refund question from Globex", 1500, [
  {
    role: "user",
    text: "A customer asks whether annual plans can be refunded after 30 days.",
  },
  {
    role: "assistant",
    text: "Our policy allows a prorated refund within 60 days on annual plans. After that we offer credit instead. I can reply to the customer with that wording if you like.",
  },
]);
await conversation("sentinel", "Access request review", 3000, [
  {
    role: "user",
    text: "Jonas asked for admin access to the billing workspace. Is that ok?",
  },
  {
    role: "assistant",
    text: "Jonas is in Finance and already has editor rights. Admin would let him change payment methods, which only two people can do today. I'd suggest granting it for 7 days instead of permanently.",
  },
]);
console.log("seed: 6 conversations with tool calls");

// ---------- Group channel ----------
const group = await tryApi("group", "POST", "/api/groups", {
  agentIds: [bots.atlas, bots.nova, bots.ledger],
});
const groupId: string | undefined = group?.channel?.id ?? group?.id;
if (groupId) {
  const rows: [string | null, string, number][] = [
    [
      null,
      "We need a plan for the January promo. Atlas, what did competitors do last year?",
      50,
    ],
    [
      bots.atlas,
      "Northwind ran 20% off annual plans for two weeks; Contoso bundled a free onboarding call. Both announced on the first Monday of January.",
      49,
    ],
    [
      bots.nova,
      "I can draft the email and a landing page headline once we pick the offer.",
      48,
    ],
    [null, "Ledger, can we afford 20% off annual?", 46],
    [
      bots.ledger,
      "Yes. At last January's volume it costs about $18k in revenue, inside the promo budget of $25k.",
      45,
    ],
  ];
  for (const [agentId, text, age] of rows) {
    await sql`insert into group_messages (id, channel_id, owner_user_id, agent_id, text, status, created_at)
      values (${`seed-${crypto.randomUUID()}`}, ${groupId}, ${OWNER}, ${agentId}, ${text}, 'completed', ${minutes(age)})`;
  }
  await sql`update channels set title = 'January promo plan', last_message = ${rows.at(-1)![1]},
    last_message_at = ${minutes(45)}, last_message_agent_id = ${bots.ledger} where id = ${groupId}`;
  console.log("seed: group channel");
}

// ---------- Memory ----------
for (const content of [
  "I prefer short answers with a table when comparing options.",
  "Our fiscal year starts in February.",
  "Maya Chen leads marketing; Jonas Weber leads finance.",
  "Never email customers on weekends.",
  "Use British spelling in anything published.",
]) {
  await tryApi("memory", "POST", "/api/memory", { content });
}

// ---------- Skills ----------
for (const skill of [
  {
    slug: "weekly-report",
    title: "Weekly report",
    summary: "Turn the week's notes into a status report.",
    instructions:
      "Group updates by project. Lead with risks. Keep it under 300 words.",
  },
  {
    slug: "invoice-reminder",
    title: "Invoice reminder",
    summary: "A polite reminder for an overdue invoice.",
    instructions:
      "Mention the invoice number, amount and due date. Offer a call. Never threaten.",
  },
  {
    slug: "release-notes",
    title: "Release notes",
    summary: "Write release notes from merged changes.",
    instructions: "One line per change, grouped as New, Improved and Fixed.",
  },
]) {
  await tryApi(`skill ${skill.slug}`, "POST", "/api/plugins/skills", skill);
}

// ---------- Routines and a goal ----------
await tryApi("routine", "POST", "/api/routines", {
  agentId: bots.ledger,
  channelId: finance.channelId,
  title: "Monday overdue invoices",
  instruction: "List overdue invoices and draft reminders.",
  cron: "0 9 * * 1",
  timezone: "Europe/London",
});
await tryApi("routine", "POST", "/api/routines", {
  agentId: bots.atlas,
  channelId: research.channelId,
  title: "Competitor news digest",
  instruction: "Summarise competitor news from the past week.",
  cron: "0 8 * * 5",
  timezone: "Europe/London",
});
await tryApi("routine", "POST", "/api/routines", {
  agentId: bots.pulse,
  channelId: incident.channelId,
  title: "Daily deploy summary",
  instruction: "Summarise yesterday's deploys and any alerts.",
  cron: "30 7 * * *",
  timezone: "Europe/London",
});
await tryApi("goal", "POST", "/api/responsibilities", {
  agentId: bots.ledger,
  channelId: finance.channelId,
  title: "Keep overdue invoices under $5k",
  instruction:
    "Check overdue invoices daily and send reminders when they pass 7 days.",
  successCriteria: "Total overdue stays under $5,000.",
  recurring: true,
});
await tryApi("goal", "POST", "/api/responsibilities", {
  agentId: bots.nova,
  channelId: launch.channelId,
  title: "Ship the v2 launch post",
  instruction: "Get the v2 launch post approved and scheduled.",
  successCriteria: "The post is published on the blog.",
  endsWhenMet: true,
});

// ---------- Approvals ----------
async function approval(
  id: string,
  botKey: string,
  thread: { threadId: string },
  toolCallId: string,
  toolRef: string,
  effect: string,
  scope: string,
  args: unknown,
  status: string,
  decision: string | null,
  age: number,
) {
  const runId = `seed-run-${id}`;
  const action = {
    actorId: OWNER,
    botId: bots[botKey],
    toolRef,
    effect,
    scope,
    args,
    runId,
    threadId: thread.threadId,
    toolCallId,
    actionDigest: `seed-${id}`,
    userTurns: 2,
  };
  await sql`insert into approval_requests (id, owner_user_id, run_id, tool_call_id, action_digest, action, status, decision, created_at, decided_at)
    values (${`seed-${id}`}, ${OWNER}, ${runId}, ${toolCallId}, ${`seed-${id}`}, ${action}, ${status}, ${decision}, ${minutes(age)}, ${decision ? minutes(age - 2) : null})
    on conflict do nothing`;
}
try {
  await approval(
    "globex-reminder",
    "ledger",
    finance,
    "call_mail_1",
    "mcp/gmail/send_email",
    "send",
    "ap@globex.example",
    { to: "ap@globex.example", subject: "Invoice INV-1042 is overdue" },
    "pending",
    null,
    60,
  );
  await approval(
    "blog-publish",
    "nova",
    launch,
    "call_pub_1",
    "mcp/cms/publish_post",
    "write",
    "blog.acme.test",
    { title: "Say hello to OpenBot v2" },
    "approved",
    "allow_once",
    170,
  );
  await approval(
    "crm-update",
    "atlas",
    research,
    "call_crm_1",
    "composio-salesforce/SALESFORCE_UPDATE_OPPORTUNITY",
    "write",
    "acme-crm",
    { opportunity: "Globex renewal", stage: "Negotiation" },
    "denied",
    "deny",
    900,
  );
  await approval(
    "slack-post",
    "pulse",
    incident,
    "call_slack_1",
    "composio-slack/SLACK_SEND_MESSAGE",
    "send",
    "app.slack.com",
    { channel: "#incidents", text: "Checkout latency resolved" },
    "completed",
    "allow_conversation",
    390,
  );
  console.log("seed: 4 approval requests");
} catch (error) {
  console.warn(`seed: skipped approvals: ${(error as Error).message}`);
}

// ---------- A few extra audit rows (the API calls above already wrote bot.created etc.) ----------
try {
  for (const [type, target, targetId, payload, age] of [
    [
      "approval.rule_changed",
      "approval_rule",
      "seed-rule-1",
      { toolRef: "mcp/gmail/*", decision: "ask" },
      300,
    ],
    [
      "mcp.account_connected",
      "mcp_server",
      "acme-crm",
      { title: "Acme CRM" },
      600,
    ],
    [
      "configuration.changed",
      "setting",
      "approvals",
      { field: "default", to: "ask" },
      1200,
    ],
  ] as const) {
    await sql`insert into audit_events (actor_user_id, event_type, target_type, target_id, payload, created_at)
      values (${OWNER}, ${type}, ${target}, ${targetId}, ${payload}, ${minutes(age)})`;
  }
} catch (error) {
  console.warn(`seed: skipped audit rows: ${(error as Error).message}`);
}

console.log("seed: done");
await sql.end();
