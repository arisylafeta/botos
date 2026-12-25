import { expect, test } from "bun:test";
import { lastValueFrom, toArray } from "rxjs";
import { buildAgents } from "../../src/agent-builder";

test("<artifact_design> is injected only when the turn holds artifact tools", async () => {
  const saved = { ...process.env };
  delete process.env.SUPABOTS_RUNTIME;
  delete process.env.SUPABOTS_PROVIDER;
  const prompts: string[] = [];
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as {
        messages?: { role?: string; content?: string }[];
      };
      const system = body.messages?.find(
        (m) => m.role === "system" || m.role === "developer",
      );
      prompts.push(String(system?.content ?? ""));
      return new Response(
        `${chunk({ role: "assistant", content: "ok" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.port}/v1`;
  try {
    const agents = await buildAgents(
      [
        {
          id: "bot-1",
          name: "Assistant",
          type: "built_in",
          systemPrompt: "Be helpful.",
        },
      ],
      { provider: "openai", defaultModel: "gpt-4.1" },
      "sk-test-key",
    );
    const turn = (runId: string, names: string[]) =>
      lastValueFrom(
        agents["bot-1"]!.run({
          threadId: runId,
          runId,
          state: {},
          context: [],
          forwardedProps: {},
          messages: [{ id: "m1", role: "user", content: "hi" }],
          tools: names.map((name) => ({
            name,
            description: name,
            parameters: { type: "object", properties: {} },
          })),
        }).pipe(toArray()),
      );
    await turn("with", ["artifact_create"]);
    await turn("without", []);
    expect(prompts[0]).toContain("<artifact_design>");
    expect(prompts[0]).toContain("[Title](/artifacts/<id>)");
    expect(prompts[0]).toContain("Always pass a fitting `icon` slug");
    expect(prompts[1]).not.toContain("<artifact_design>");
  } finally {
    server.stop(true);
    process.env = saved;
  }
});
