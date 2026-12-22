import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import {
  type E2EEnvironment,
  resolveChromiumExecutablePath,
  startE2EEnvironment,
} from "./harness";
import {
  E2E_APPROVAL_DONE_TEXT,
  E2E_APPROVAL_TITLE,
  E2E_CHART_DONE_TEXT,
  E2E_CHART_TITLE,
} from "./llm-stub";

const asked = process.env.SUPABOTS_E2E === "1";

const CHART_PROMPT = "Show a Q4 revenue bar chart by team.";
const APPROVAL_PROMPT = "Please deploy release v2.4.0 to staging.";

describe.skipIf(!asked)("Tier 3 Playwright E2E Smoke Suite", () => {
  let env: E2EEnvironment;
  let browser: Browser;
  let page: Page;
  let channelUrl = "";
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const badResponses: string[] = [];

  beforeAll(async () => {
    env = await startE2EEnvironment();
    const executablePath = resolveChromiumExecutablePath();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    page = await context.newPage();

    page.on("pageerror", (error) => {
      pageErrors.push(error.stack ?? error.message);
    });
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("response", (response) => {
      if (response.status() >= 400) {
        badResponses.push(`${response.status()} ${response.url()}`);
      }
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await env?.teardown().catch(() => {});
  }, 30_000);

  function assertNoBrowserErrors() {
    expect(
      pageErrors,
      `Uncaught page errors:\n${pageErrors.join("\n")}`,
    ).toEqual([]);
    expect(
      consoleErrors,
      `Console errors:\n${consoleErrors.join("\n")}\nBad HTTP responses:\n${badResponses.join("\n")}`,
    ).toEqual([]);
  }

  test("1. Boot & Auth: completes onboarding and lands cleanly in workspace", async () => {
    await page.goto(env.baseUrl, { waitUntil: "networkidle" });

    // On a fresh DB, single-user dev actor walks through onboarding (Welcome -> Name).
    if (page.url().includes("/onboarding")) {
      const continueButton = page.getByRole("button", { name: "Continue" });
      if (await continueButton.isVisible().catch(() => false)) {
        await continueButton.click();
      }
      const nameInput = page.getByLabel("Name");
      if (
        await nameInput
          .waitFor({ state: "visible", timeout: 5_000 })
          .then(() => true)
          .catch(() => false)
      ) {
        await nameInput.fill("E2E Tester");
      }
      const getStarted = page.getByRole("button", { name: "Get started" });
      await getStarted.waitFor({ state: "visible", timeout: 15_000 });
      await getStarted.click();
    }

    // Composer is visible on the workspace home once onboarding completes.
    const homeComposer = page.locator(
      '[data-slot="composer-input"] [contenteditable="true"], [data-slot="composer-input"] textarea',
    );
    await homeComposer.first().waitFor({ state: "visible", timeout: 20_000 });
    expect(page.url()).toContain(env.baseUrl);
    expect(page.url()).not.toContain("/sign");
    expect(page.url()).not.toContain("/onboarding");

    assertNoBrowserErrors();
  }, 30_000);

  test("2. Chat Stream + Gallery Card: streams SSE reply and renders showBarChart", async () => {
    const homeComposer = page
      .locator(
        '[data-slot="composer-input"] [contenteditable="true"], [data-slot="composer-input"] textarea',
      )
      .first();
    await homeComposer.waitFor({ state: "visible", timeout: 15_000 });
    await homeComposer.click();
    await page.keyboard.type(CHART_PROMPT);
    await page.keyboard.press("Enter");

    // Starting from workspace home creates and opens a channel route.
    await page.waitForURL(/\/channel\/.+/, { timeout: 20_000 });
    channelUrl = page.url();

    // Wait for user prompt, streamed bar chart card, and final assistant text.
    await page.getByText(CHART_PROMPT).first().waitFor({ timeout: 20_000 });
    const chartCard = page
      .locator("figure")
      .filter({ hasText: E2E_CHART_TITLE })
      .first();
    await chartCard.waitFor({ state: "visible", timeout: 20_000 });
    await chartCard
      .getByText("Sales", { exact: true })
      .waitFor({ state: "visible" });
    await chartCard
      .getByText("Engineering", { exact: true })
      .waitFor({ state: "visible" });
    await chartCard
      .getByText("Support", { exact: true })
      .waitFor({ state: "visible" });
    expect(
      await chartCard.locator("[data-exact-figure]").count(),
    ).toBeGreaterThanOrEqual(3);

    await page
      .getByText(E2E_CHART_DONE_TEXT)
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });

    expect(env.llmStub.requestCount()).toBeGreaterThanOrEqual(2);
    assertNoBrowserErrors();
  }, 30_000);

  test("3. waiting_input Approval Card: pauses on askApproval, clicks Approve, and resumes", async () => {
    const composer = page.locator('textarea[aria-label^="Message"]').first();
    await composer.waitFor({ state: "visible", timeout: 15_000 });
    await composer.fill(APPROVAL_PROMPT);
    await composer.press("Enter");

    const card = page
      .locator('[data-slot="decision-card"]')
      .filter({ hasText: E2E_APPROVAL_TITLE });
    await card.waitFor({ state: "visible", timeout: 20_000 });
    await card
      .getByText("Waiting on you")
      .waitFor({ state: "visible", timeout: 10_000 });

    const approveButton = card.getByRole("button", { name: "Approve" });
    await approveButton.waitFor({ state: "visible", timeout: 10_000 });
    await approveButton.click();

    // Card folds into Approved state and the resumed assistant turn completes.
    await card
      .getByText("Approved")
      .waitFor({ state: "visible", timeout: 15_000 });
    await page
      .getByText(E2E_APPROVAL_DONE_TEXT)
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });

    assertNoBrowserErrors();
  }, 30_000);

  test("4. Reload Persistence: full history survives page.reload() from Postgres", async () => {
    expect(channelUrl).toMatch(/\/channel\/.+/);
    await page.reload({ waitUntil: "networkidle" });

    await page
      .getByText(CHART_PROMPT)
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });
    const chartCard = page
      .locator("figure")
      .filter({ hasText: E2E_CHART_TITLE })
      .first();
    await chartCard.waitFor({ state: "visible", timeout: 20_000 });
    await chartCard
      .getByText("Sales", { exact: true })
      .waitFor({ state: "visible" });
    expect(
      await chartCard.locator("[data-exact-figure]").count(),
    ).toBeGreaterThanOrEqual(3);
    await page
      .getByText(E2E_CHART_DONE_TEXT)
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });

    const card = page
      .locator('[data-slot="decision-card"]')
      .filter({ hasText: E2E_APPROVAL_TITLE });
    await card.waitFor({ state: "visible", timeout: 20_000 });
    await card
      .getByText("Approved")
      .waitFor({ state: "visible", timeout: 15_000 });
    await page
      .getByText(E2E_APPROVAL_DONE_TEXT)
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });

    assertNoBrowserErrors();
  }, 30_000);
});
