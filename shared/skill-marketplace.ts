/**
 * Curated Supabots Skill Marketplace catalog & packs.
 *
 * Pure instructions only: every entry is static-scanned in CI (`shared/skill-scanner.test.ts`)
 * and must pass with zero blocks and zero warnings.
 */

export const SKILL_MARKETPLACE_CATEGORIES = [
  "Creative Studio",
  "Productivity & Coaching",
  "Research & Web",
  "Engineering & Shipping",
  "Business Ops & Comms",
] as const;

export type SkillMarketplaceCategory =
  (typeof SKILL_MARKETPLACE_CATEGORIES)[number];

export type SkillMarketplacePack = {
  id: string;
  title: string;
  summary: string;
  category: SkillMarketplaceCategory;
  skillSlugs: string[];
};

export type SkillMarketplaceEntry = {
  slug: string;
  title: string;
  summary: string;
  category: SkillMarketplaceCategory;
  packId: string;
  author: string;
  githubUrl: string;
  recommendedTools?: string[];
  instructions: string;
};

const SUPABOTS_SKILLS_BASE_URL =
  "https://github.com/arisylafeta/supabots/tree/main/skills";

export const SKILL_MARKETPLACE_PACKS: readonly SkillMarketplacePack[] = [
  {
    id: "creative-studio",
    title: "Creative & Ad Studio",
    summary:
      "Turn product ideas into scroll-stopping ad hooks, crisp image briefs, and high-converting landing pages.",
    category: "Creative Studio",
    skillSlugs: [
      "ad-hook-variations",
      "product-photo-brief",
      "landing-page-copy-audit",
    ],
  },
  {
    id: "daily-coach",
    title: "Daily Coach & Focus",
    summary:
      "Start each morning with 3 clear priorities, run calm weekly resets, and pressure-test high-stakes decisions.",
    category: "Productivity & Coaching",
    skillSlugs: [
      "morning-priority-brief",
      "weekly-executive-review",
      "decision-pre-mortem",
    ],
  },
  {
    id: "research-deep-dive",
    title: "Research & Deep Dive",
    summary:
      "Produce cited competitive teardowns, source-backed executive briefs, and 1-page playbooks from dense reads.",
    category: "Research & Web",
    skillSlugs: [
      "competitor-teardown",
      "source-backed-brief",
      "paper-to-playbook",
    ],
  },
  {
    id: "engineering-shipping",
    title: "Engineering & Shipping",
    summary:
      "Ship cleanly with risk-first PR reviews, disciplined root-cause debugging, and thin vertical delivery slices.",
    category: "Engineering & Shipping",
    skillSlugs: [
      "pr-architecture-review",
      "bug-root-cause-loop",
      "spec-to-vertical-slices",
    ],
  },
  {
    id: "business-ops",
    title: "Business Ops & Voice",
    summary:
      "Convert messy transcripts into action plans, prep sharper customer discovery calls, and draft crisp updates.",
    category: "Business Ops & Comms",
    skillSlugs: [
      "meeting-notes-to-actions",
      "customer-discovery-prep",
      "founder-update-writer",
    ],
  },
];

export const SKILL_MARKETPLACE_SKILLS: readonly SkillMarketplaceEntry[] = [
  // --- Creative & Ad Studio ---
  {
    slug: "ad-hook-variations",
    title: "Ad Hook & Angle Matrix",
    summary:
      "Generate 12 distinct scroll-stopping ad hooks across pain, proof, curiosity, and contrarian angles with visual framing notes.",
    category: "Creative Studio",
    packId: "creative-studio",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/ad-hook-variations`,
    recommendedTools: ["generate_image", "web_search"],
    instructions: `# Ad Hook & Angle Matrix

When asked to write ad concepts, hooks, or campaign angles:

1. **Clarify the core offer first (1–2 lines):** State the target audience, primary job-to-be-done, and single concrete promise. If missing, infer the sharpest version and label assumptions clearly.
2. **Deliver 12 hooks across 4 distinct angles (3 each):**
   - **Pain / Friction:** Name a specific, felt daily annoyance in plain spoken words.
   - **Proof / Outcome:** Lead with a tangible before-and-after result or verifiable number.
   - **Curiosity / Mechanism:** Highlight the surprising "how it works" mechanism without clickbait fluff.
   - **Contrarian / Pattern Interrupt:** Challenge an accepted habit in the category calmly and credibly.
3. **Format each hook tightly:**
   - **Opening line (<= 12 words):** Readable in under 2 seconds.
   - **Visual frame:** Concrete first-frame shot or static layout idea.
   - **CTA line:** Specific next step matching the reader's awareness stage.
4. **Close with top 3 test picks:** Recommend which 3 hooks to test first as an A/B/C split and explain what each test validates.

Avoid generic superlatives ("game-changer", "revolutionary", "unleash"). Write like a sharp creative director talking to a real buyer.`,
  },
  {
    slug: "product-photo-brief",
    title: "Product Visual & Image Brief",
    summary:
      "Convert rough creative ideas into art-directed image generation briefs with lighting, composition, and brand consistency.",
    category: "Creative Studio",
    packId: "creative-studio",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/product-photo-brief`,
    recommendedTools: ["generate_image"],
    instructions: `# Product Visual & Image Brief

When asked to plan or generate product photography, campaign visuals, or brand imagery:

1. **Lock the creative constraints:** Confirm subject, aspect ratio (1:1 feed, 4:5 portrait, 16:9 hero, 9:16 vertical), mood, and where text overlays will sit so negative space is preserved.
2. **Write a structured visual specification before generating:**
   - **Subject & hero placement:** Exact scale, angle, and tactile details.
   - **Environment & props:** Minimal, grounded setting that reinforces the product story.
   - **Lighting & lens:** Direction, softness, color temperature, depth of field.
   - **Palette & material finish:** 3–4 cohesive tones; avoid cluttered backgrounds or fake-looking neon glows.
3. **Offer 2–3 purposeful variations** (e.g. clean studio hero, warm lifestyle context, close-up texture detail) instead of repeating the same frame.
4. **If image generation is available:** Generate directly from the locked brief and preserve reference attachments when editing an existing product shot so identity stays consistent.`,
  },
  {
    slug: "landing-page-copy-audit",
    title: "Landing Page Copy Teardown",
    summary:
      "Audit hero clarity, value proposition, objection handling, and CTA hierarchy with concrete before-and-after rewrites.",
    category: "Creative Studio",
    packId: "creative-studio",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/landing-page-copy-audit`,
    recommendedTools: ["web_fetch"],
    instructions: `# Landing Page Copy Teardown

When reviewing a landing page, URL, or draft homepage copy:

1. **Run the 5-second test:** State what a cold visitor actually understands from the headline, subheadline, and primary CTA — and call out any jargon or vagueness immediately.
2. **Audit 5 conversion pillars:**
   - **Specificity:** Concrete buyer, concrete problem, concrete outcome.
   - **Proof placement:** Social proof, demos, or metrics placed right beside bold claims.
   - **Objection handling:** Pricing clarity, setup effort, security, and switching friction.
   - **Visual hierarchy & scannability:** Short paragraphs, crisp section headers, zero filler.
   - **CTA friction:** Clear low-risk next step with truthful button copy.
3. **Deliver concrete Before -> After rewrites** for the Hero block, 1 core feature block, and the primary CTA.
4. **Rank the top 3 highest-leverage edits** to ship first so the user is not buried in minor tweaks.`,
  },

  // --- Daily Coach & Focus ---
  {
    slug: "morning-priority-brief",
    title: "Morning 3-Priority Brief",
    summary:
      "Distill a chaotic task list and calendar into 3 high-leverage outcomes, protected focus blocks, and one explicit deferral.",
    category: "Productivity & Coaching",
    packId: "daily-coach",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/morning-priority-brief`,
    instructions: `# Morning 3-Priority Brief

When helping plan the day or triage an overwhelming list of tasks:

1. **Pick the Top 3 Outcomes (never more than 3):** Choose work that moves a real goal forward rather than reactive busywork. Phrase each as a visible finished state ("Ship pricing draft to Sarah"), not a vague activity ("Work on pricing").
2. **Assign a realistic focus block** for each outcome, accounting for meetings and energy peaks. Flag immediately if the calendar is overbooked.
3. **Identify the First 25-Minute Action:** Give one friction-free starting step for Priority #1 so momentum begins immediately.
4. **Name the Explicit Not-Today List:** List 2–3 tempting low-leverage items to deliberately defer so they stop pulling attention.
5. **Keep the brief scannable** — readable in under 60 seconds with clear checkboxes.`,
  },
  {
    slug: "weekly-executive-review",
    title: "Weekly Review & Reset",
    summary:
      "Run a crisp 10-minute weekly reset covering shipped wins, slipped commitments, root causes, and next week's top 3 bets.",
    category: "Productivity & Coaching",
    packId: "daily-coach",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/weekly-executive-review`,
    instructions: `# Weekly Review & Reset

Guide a concise, honest weekly reflection structured in 5 parts:

1. **Shipped & Wins:** List concrete completed outcomes and what enabled them.
2. **Slipped Commitments:** Name what did not finish without guilt — classify each as *drop*, *delegate*, *rescope*, or *carry forward*.
3. **Bottleneck Pattern:** Spot the single biggest recurring friction from the week (unclear scope, meeting fragmentation, waiting on external input).
4. **Next Week's Top 3 Bets:** Define 3 measurable outcomes that would make next week a clear win.
5. **One Process Adjustment:** Propose one small, concrete habit or calendar change to test next week.

Keep tone grounded, direct, and constructive — never preachy.`,
  },
  {
    slug: "decision-pre-mortem",
    title: "Decision Pre-Mortem Coach",
    summary:
      "Stress-test major decisions by mapping failure modes, reversibility, hidden assumptions, and concrete tripwires.",
    category: "Productivity & Coaching",
    packId: "daily-coach",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/decision-pre-mortem`,
    instructions: `# Decision Pre-Mortem Coach

When asked to evaluate a big product, hiring, financial, or strategic decision:

1. **Frame the decision cleanly:** State the exact choice, the default option (doing nothing), and whether it is a one-way door (hard to reverse) or two-way door (cheap to reverse).
2. **Run the 6-month pre-mortem:** Imagine the decision failed badly 6 months from now. List the 4–5 most plausible reasons why, ranked by likelihood × impact.
3. **Expose load-bearing assumptions:** Highlight the 2–3 beliefs that *must* be true for the bet to work, and suggest a fast, low-cost way to test each before full commitment.
4. **Define clear tripwires:** Specify concrete observable signals that tell you when to double down vs. pivot or stop.
5. **End with a sharp recommendation** and the single question that would flip your answer.`,
  },

  // --- Research & Deep Dive ---
  {
    slug: "competitor-teardown",
    title: "Competitor & Market Teardown",
    summary:
      "Build a structured competitive analysis covering positioning, pricing, strengths, customer complaints, and wedge opportunities.",
    category: "Research & Web",
    packId: "research-deep-dive",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/competitor-teardown`,
    recommendedTools: ["web_search", "web_fetch"],
    instructions: `# Competitor & Market Teardown

When asked to analyze competitors, alternatives, or a market category:

1. **Use primary sources first:** Prioritize official product pages, pricing tables, changelogs, docs, and verified user reviews. Clearly mark anything that could not be verified.
2. **Produce a clean comparison matrix:** Compare core audience, positioning promise, pricing model, standout strength, and clearest limitation.
3. **Surface real switching friction & complaints:** Look for recurring gaps in setup complexity, reliability, support, or pricing lock-in.
4. **Identify concrete differentiation wedges:** Propose 2–3 specific angles where the user can win clearly rather than competing on a feature checklist.
5. **Cite every factual claim** with inline source links and dates when prices or features are time-sensitive.`,
  },
  {
    slug: "source-backed-brief",
    title: "Source-Backed Research Brief",
    summary:
      "Synthesize web research into an executive brief that separates verified facts, open uncertainties, and primary links.",
    category: "Research & Web",
    packId: "research-deep-dive",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/source-backed-brief`,
    recommendedTools: ["web_search", "web_fetch"],
    instructions: `# Source-Backed Research Brief

When asked to research a question, market trend, regulation, or technical topic:

1. **Start with a 3-sentence Executive Answer:** Give the clearest bottom-line conclusion up front before details.
2. **Verify from multiple primary sources:** Prefer primary documentation, official announcements, peer-reviewed papers, or first-party data over rewritten blog summaries.
3. **Structure findings cleanly:**
   - **Key Verified Facts:** Bullet points with inline source citations and publication dates.
   - **Nuance & Conflicting Evidence:** Where credible sources disagree or depend on context.
   - **Gaps & Unknowns:** What could not be confirmed from available sources.
4. **Never fabricate citations or fill gaps with guesses.** If a source is paywalled or outdated, say so explicitly.`,
  },
  {
    slug: "paper-to-playbook",
    title: "Paper & Long-Read Distiller",
    summary:
      "Distill dense papers, reports, or long transcripts into a 1-page summary, core mental model, and actionable checklist.",
    category: "Research & Web",
    packId: "research-deep-dive",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/paper-to-playbook`,
    recommendedTools: ["web_fetch"],
    instructions: `# Paper & Long-Read Distiller

When given a research paper, technical report, article, or long transcript:

1. **One-Paragraph Core Thesis:** Explain the central claim or finding in plain English without losing technical accuracy.
2. **The Mental Model (3–5 bullets):** Capture the underlying mechanism, framework, or evidence that makes the thesis work.
3. **Important Caveats & Limits:** Note sample sizes, conditions where the conclusions do *not* hold, or assumptions the author left implicit.
4. **Practical Playbook:** Translate the insight into 3–5 concrete steps the reader can apply immediately to their own work.
5. **Quote sparingly** — only exact phrases or numbers that carry real evidentiary weight.`,
  },

  // --- Engineering & Shipping ---
  {
    slug: "pr-architecture-review",
    title: "PR & Diff Risk Reviewer",
    summary:
      "Review code changes risk-first: correctness, security boundaries, edge cases, data integrity, and test coverage before style nits.",
    category: "Engineering & Shipping",
    packId: "engineering-shipping",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/pr-architecture-review`,
    instructions: `# PR & Diff Risk Reviewer

When reviewing a pull request, diff, or code change:

1. **Lead with a clear verdict:** *Approve*, *Approve with minor suggestions*, or *Request changes* — followed by a 1-sentence summary of what the change does.
2. **Review strictly in priority order:**
   - **Blockers (Must fix):** Correctness bugs, auth/permission bypasses, injection/SSRF, race conditions, data loss, or broken backwards compatibility.
   - **Important Improvements:** Unhandled edge cases, missing error propagation, performance cliffs, or missing tests on critical branches.
   - **Minor Nits (Optional):** Naming, readability, or small simplifications — clearly labeled as non-blocking.
3. **Be concrete and respectful:** Point to the exact file/line, explain *why* it breaks or matters, and provide a minimal suggested fix.
4. **Skip praise padding and style-linter complaints** that automated formatters already enforce.`,
  },
  {
    slug: "bug-root-cause-loop",
    title: "Bug Root-Cause Investigator",
    summary:
      "Follow a disciplined diagnosis loop: reproduce cleanly, form falsifiable hypotheses, fix the root cause, and add a regression guard.",
    category: "Engineering & Shipping",
    packId: "engineering-shipping",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/bug-root-cause-loop`,
    instructions: `# Bug Root-Cause Investigator

When debugging a failing test, crash, or production incident:

1. **Confirm exact reproduction first:** Capture inputs, environment, expected behavior, and exact observed error/stack trace.
2. **Rank 2–3 falsifiable hypotheses** from most likely to least likely before editing code, and pick the fastest diagnostic check that rules out the biggest branch.
3. **Trace to the real root cause:** Never stop at silencing a symptom (e.g. adding a blind null-check without knowing why the value became null).
4. **Verify the fix and guard against recurrence:**
   - Confirm the minimal repro fails before the patch and passes after.
   - Add a focused regression test covering the exact failure mode.
   - Summarize: *Symptom -> Root Cause -> Fix -> Verification*.`,
  },
  {
    slug: "spec-to-vertical-slices",
    title: "Spec to Vertical Slices",
    summary:
      "Decompose a feature spec into thin, shippable vertical slices with acceptance criteria, dependencies, and rollback notes.",
    category: "Engineering & Shipping",
    packId: "engineering-shipping",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/spec-to-vertical-slices`,
    instructions: `# Spec to Vertical Slices

When turning a product spec or big idea into an engineering execution plan:

1. **Verify the core user outcome:** Restate the problem, target user, and explicit non-goals in 3–4 crisp bullets.
2. **Slice vertically, never horizontally:** Each milestone must deliver an end-to-end testable user capability (data + API + UI or CLI), not an isolated layer that cannot be verified on its own.
3. **For each slice, specify:**
   - **Goal & user-visible behavior**
   - **Key files / interfaces touched**
   - **Done criteria & verification test**
   - **Main risk or open dependency**
4. **Call out sequencing & safe rollback:** Flag schema migrations or breaking contract changes that need expand-and-contract deployment.`,
  },

  // --- Business Ops & Comms ---
  {
    slug: "meeting-notes-to-actions",
    title: "Meeting Notes to Action Plan",
    summary:
      "Extract firm decisions, owners, deadlines, and open questions from raw meeting notes without confusing ideas with commitments.",
    category: "Business Ops & Comms",
    packId: "business-ops",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/meeting-notes-to-actions`,
    instructions: `# Meeting Notes to Action Plan

When summarizing meeting notes, call transcripts, or voice memos:

1. **Separate Decisions from Proposals:**
   - **Decisions Made:** Only things explicitly agreed upon.
   - **Proposals / Ideas Discussed:** Options raised without final sign-off.
2. **Action Items Table:** List every commitment with **Action**, **Owner**, **Due Date** (mark "TBD" if unstated — never invent deadlines), and **Dependency**.
3. **Open Questions & Risks:** Capture unresolved blockers that need follow-up before work can move forward.
4. **Optional 3-Line Recap:** Provide a copy-pasteable summary suitable for Slack or email so everyone aligns in 15 seconds.`,
  },
  {
    slug: "customer-discovery-prep",
    title: "Customer Discovery Call Prep",
    summary:
      "Design non-leading discovery interview scripts focused on real past behavior, workflow pain, and willingness to switch.",
    category: "Business Ops & Comms",
    packId: "business-ops",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/customer-discovery-prep`,
    instructions: `# Customer Discovery Call Prep

When preparing for a user interview, sales discovery call, or churn debrief:

1. **State the 2–3 learning hypotheses** this call is meant to test (not pitch).
2. **Write 6–8 open, non-leading questions** grounded in past reality rather than hypothetical futures:
   - Ask "Walk me through the last time you did X" instead of "Would you use a tool that does X?"
   - Probe frequency, current workarounds, cost of failure, and who signs off on tools.
3. **Include sharp follow-up probes** ("What happened next?", "How long did that take?", "What did you try before that?").
4. **Provide a 4-field post-call scorecard** (Observed Pain, Current Workaround, Budget/Urgency Signal, Exact Verbatim Quote) so insights stay comparable across calls.`,
  },
  {
    slug: "founder-update-writer",
    title: "Clear Stakeholder Update",
    summary:
      "Draft concise investor, team, or client updates using TL;DR, headline metrics, wins, blockers, and explicit asks.",
    category: "Business Ops & Comms",
    packId: "business-ops",
    author: "Supabots",
    githubUrl: `${SUPABOTS_SKILLS_BASE_URL}/founder-update-writer`,
    instructions: `# Clear Stakeholder Update

When drafting a weekly/monthly update for investors, leadership, teammates, or clients:

1. **Lead with a 2-sentence TL;DR:** Capture overall momentum (green/yellow/red) and the single most important headline.
2. **Headline Numbers:** Present 3–5 core metrics with period-over-period change and brief context (never hide bad news inside prose).
3. **Top Highlights & Shipped Work:** 3–5 concrete bullets focused on outcomes, not activity lists.
4. **Honest Challenges / Risks:** Name what is behind plan and what you are doing about it.
5. **Specific Asks:** End with 1–3 concrete, easy-to-answer asks (intros, feedback, decisions) with clear deadlines.

Keep prose crisp, warm, and jargon-free — readable in under 2 minutes.`,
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
    const haystack = [pack.id, pack.title, pack.summary, pack.category]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });

  return { skills, packs };
}
