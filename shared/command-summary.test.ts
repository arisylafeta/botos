import { describe, expect, test } from "bun:test";
import { summarizeShellCommand } from "./command-summary";

describe("summarizeShellCommand", () => {
  test("uses explicit summary override when provided", () => {
    expect(
      summarizeShellCommand(
        "cd /workspace/computers/agent_25053d10 && bun test",
        true,
        "Running smoke suite…",
      ),
    ).toEqual({ label: "Running smoke suite" });

    expect(summarizeShellCommand("git status", false, "   ")).toEqual({
      label: "Checked git status",
    });
  });

  test("strips leading boilerplate: cd, set, export, env prefixes, nohup, and subshell wrappers", () => {
    expect(
      summarizeShellCommand(
        "cd /workspace/computers/agent_25053d10-1234-5678 && bun test",
        true,
      ),
    ).toEqual({ label: "Running tests" });

    expect(
      summarizeShellCommand(
        "set -euo pipefail\nexport NODE_ENV=test\ncd /workspace/computers/agent_25053d10/repo\nbun test 2>&1 | tail -n 30",
        false,
      ),
    ).toEqual({ label: "Ran tests" });

    expect(
      summarizeShellCommand(
        "(cd /workspace/computers/agent_25053d10 && NODE_ENV=production CI=1 npm run build)",
        true,
      ),
    ).toEqual({ label: "Building project" });

    expect(
      summarizeShellCommand(
        'bash -lc "set -e; export FOO=bar; cd /workspace/app && git status"',
        true,
      ),
    ).toEqual({ label: "Checking git status" });

    expect(
      summarizeShellCommand(
        "FOO=1 nohup python3 /workspace/scripts/sync_orders.py >/tmp/sync.log 2>&1 &",
        true,
      ),
    ).toEqual({ label: "Running sync_orders.py" });

    expect(
      summarizeShellCommand("timeout 60 env CI=1 bunx vitest run", false),
    ).toEqual({ label: "Ran tests" });
  });

  test("summarizes git commands in present and past tense", () => {
    const cases: [string, string, string][] = [
      ["git status", "Checking git status", "Checked git status"],
      [
        "git -C /workspace/repo diff --stat",
        "Inspecting git diff",
        "Inspected git diff",
      ],
      [
        "git --no-pager log -n 10 --oneline",
        "Checking git history",
        "Checked git history",
      ],
      [
        "git clone https://ghp_secret1234567890@github.com/openbot/botos.git",
        "Cloning botos",
        "Cloned botos",
      ],
      [
        "git clone git@github.com:openbot/smart-tools.git",
        "Cloning smart-tools",
        "Cloned smart-tools",
      ],
      [
        "git pull origin main",
        "Pulling latest changes",
        "Pulled latest changes",
      ],
      [
        "git push -u origin feat/smart-command-summaries",
        "Pushing changes",
        "Pushed changes",
      ],
      [
        'git commit -m "feat: smart summaries"',
        "Committing changes",
        "Committed changes",
      ],
      ["git checkout -b feat/new", "Switching branch", "Switched branch"],
      ["git switch main", "Switching branch", "Switched branch"],
      ["git branch -a", "Switching branch", "Switched branch"],
      [
        "git worktree add ../wt feat/wt",
        "Managing git worktree",
        "Updated git worktree",
      ],
    ];

    for (const [cmd, runningLabel, doneLabel] of cases) {
      expect(summarizeShellCommand(cmd, true)).toEqual({ label: runningLabel });
      expect(summarizeShellCommand(cmd, false)).toEqual({ label: doneLabel });
    }
  });

  test("summarizes test, typecheck, lint, build, and install commands", () => {
    const cases: [string, string, string][] = [
      ["bun test shared/command-summary.test.ts", "Running tests", "Ran tests"],
      ["npm test", "Running tests", "Ran tests"],
      ["npx vitest run", "Running tests", "Ran tests"],
      ["pytest -q tests/", "Running tests", "Ran tests"],
      ["python3 -m pytest tests/unit", "Running tests", "Ran tests"],
      ["npx playwright test", "Running tests", "Ran tests"],
      ["cargo test --workspace", "Running tests", "Ran tests"],
      ["tsc --noEmit", "Type-checking", "Type-checked"],
      ["bun run --cwd shared typecheck", "Type-checking", "Type-checked"],
      ["bunx biome check --error-on-warnings", "Linting code", "Linted code"],
      ["npx eslint src/", "Linting code", "Linted code"],
      ["npm run lint", "Linting code", "Linted code"],
      ["vite build", "Building project", "Built project"],
      ["bun run --cwd app build", "Building project", "Built project"],
      ["npm run build", "Building project", "Built project"],
      ["cargo build --release", "Building project", "Built project"],
      ["bun install", "Installing dependencies", "Installed dependencies"],
      ["npm ci", "Installing dependencies", "Installed dependencies"],
      [
        "pnpm install --frozen-lockfile",
        "Installing dependencies",
        "Installed dependencies",
      ],
      [
        "pip install -r requirements.txt",
        "Installing dependencies",
        "Installed dependencies",
      ],
    ];

    for (const [cmd, runningLabel, doneLabel] of cases) {
      expect(summarizeShellCommand(cmd, true)).toEqual({ label: runningLabel });
      expect(summarizeShellCommand(cmd, false)).toEqual({ label: doneLabel });
    }
  });

  test("summarizes SSH commands with and without inner remote commands", () => {
    expect(
      summarizeShellCommand(
        "ssh -i ~/.ssh/id_ed25519 root@prod.example.com",
        true,
      ),
    ).toEqual({ label: "Connecting over SSH", detail: "prod.example.com" });

    expect(summarizeShellCommand("ssh root@prod.example.com", false)).toEqual({
      label: "Connected over SSH",
      detail: "prod.example.com",
    });

    expect(
      summarizeShellCommand(
        'ssh -o StrictHostKeyChecking=no root@10.0.1.5 "cd /srv/botos && docker compose up -d"',
        true,
      ),
    ).toEqual({ label: "Deploying containers", detail: "10.0.1.5" });

    expect(
      summarizeShellCommand(
        'ssh root@10.0.1.5 "systemctl restart caddy"',
        false,
      ),
    ).toEqual({ label: "Ran SSH command", detail: "10.0.1.5" });
  });

  test("summarizes Docker and database commands", () => {
    expect(
      summarizeShellCommand("docker compose -f compose.prod.yml up -d", true),
    ).toEqual({ label: "Deploying containers" });
    expect(summarizeShellCommand("docker compose up -d", false)).toEqual({
      label: "Deployed containers",
    });

    expect(
      summarizeShellCommand("docker build -t botos:latest .", true),
    ).toEqual({ label: "Building Docker image" });
    expect(
      summarizeShellCommand("docker build -t botos:latest .", false),
    ).toEqual({ label: "Built Docker image" });

    expect(
      summarizeShellCommand("docker logs -f --tail 100 botos-api", true),
    ).toEqual({ label: "Checking container logs" });
    expect(summarizeShellCommand("docker compose logs api", false)).toEqual({
      label: "Checked container logs",
    });

    expect(summarizeShellCommand("docker ps -a", true)).toEqual({
      label: "Checking containers",
    });
    expect(summarizeShellCommand("docker compose ps", false)).toEqual({
      label: "Checked containers",
    });

    expect(
      summarizeShellCommand(
        'docker exec -i botos-db psql -U postgres -d botos -c "SELECT 1;"',
        true,
      ),
    ).toEqual({ label: "Querying database" });
    expect(
      summarizeShellCommand(
        'docker exec botos-db psql -U postgres -c "SELECT 1;"',
        false,
      ),
    ).toEqual({ label: "Queried database" });
  });

  test("summarizes file search, listing, reading, and update commands", () => {
    expect(
      summarizeShellCommand(
        'rg -n --glob "*.ts" "summarizeShellCommand" app/',
        true,
      ),
    ).toEqual({ label: "Searching files", detail: "summarizeShellCommand" });

    expect(summarizeShellCommand("grep -rn TODO src/", false)).toEqual({
      label: "Searched files",
      detail: "TODO",
    });

    expect(summarizeShellCommand("find . -name '*.tsx'", true)).toEqual({
      label: "Finding files",
    });
    expect(summarizeShellCommand("find . -name '*.tsx'", false)).toEqual({
      label: "Found files",
    });

    expect(summarizeShellCommand("ls -la app/src", true)).toEqual({
      label: "Listing files",
    });
    expect(summarizeShellCommand("tree -L 2", false)).toEqual({
      label: "Listed files",
    });

    expect(
      summarizeShellCommand(
        "cat /workspace/computers/agent_25053d10/app/package.json",
        true,
      ),
    ).toEqual({ label: "Reading package.json" });

    expect(summarizeShellCommand("head -n 40 app/src/main.tsx", false)).toEqual(
      { label: "Read main.tsx" },
    );

    expect(
      summarizeShellCommand("sed -n '1,25p' shared/tool-name.ts", false),
    ).toEqual({ label: "Read tool-name.ts" });

    expect(
      summarizeShellCommand("sed -i 's/foo/bar/g' README.md", false),
    ).toEqual({ label: "Updated files" });

    expect(summarizeShellCommand("mkdir -p dist/assets", true)).toEqual({
      label: "Updating files",
    });
    expect(summarizeShellCommand("cp a.txt b.txt", false)).toEqual({
      label: "Updated files",
    });
    expect(summarizeShellCommand("mv old.ts new.ts", false)).toEqual({
      label: "Updated files",
    });
    expect(summarizeShellCommand("rm -rf /tmp/build", false)).toEqual({
      label: "Updated files",
    });
  });

  test("summarizes network fetches without leaking query-string tokens or auth headers", () => {
    const running = summarizeShellCommand(
      'curl -fsSL -H "Authorization: Bearer sk-live-secret999" "https://api.example.com/v1/items?token=supersecret&key=123"',
      true,
    );
    expect(running).toEqual({ label: "Fetching api.example.com" });
    expect(JSON.stringify(running)).not.toContain("supersecret");
    expect(JSON.stringify(running)).not.toContain("sk-live");

    const done = summarizeShellCommand(
      "wget -qO- https://www.docs.example.org/guide?api_key=abc",
      false,
    );
    expect(done).toEqual({ label: "Fetched docs.example.org" });
    expect(JSON.stringify(done)).not.toContain("api_key");
  });

  test("summarizes script execution with basename", () => {
    expect(
      summarizeShellCommand(
        "python3 scripts/ingest_metrics.py --dry-run",
        true,
      ),
    ).toEqual({ label: "Running ingest_metrics.py" });
    expect(summarizeShellCommand("bun tools/migrate.ts", false)).toEqual({
      label: "Ran migrate.ts",
    });
    expect(
      summarizeShellCommand("node dist/server.js --port 3000", true),
    ).toEqual({ label: "Running server.js" });
  });

  test("produces clean, boilerplate-stripped, secret-free fallback details", () => {
    const fallback = summarizeShellCommand(
      "cd /workspace/computers/agent_25053d10-abcd && echo ok",
      false,
    );
    expect(fallback).toEqual({ label: "Ran command", detail: "echo ok" });
    expect(fallback.detail).not.toContain("cd /workspace");
    expect(fallback.detail).not.toContain("agent_25053d10");

    const secretFallback = summarizeShellCommand(
      "cd /workspace/computers/agent_25053d10 && mycli --token supersecretvalue https://api.example.com/hook?key=secret123",
      true,
    );
    expect(secretFallback.label).toBe("Running command");
    expect(secretFallback.detail).not.toContain("supersecretvalue");
    expect(secretFallback.detail).not.toContain("secret123");
    expect(secretFallback.detail).not.toContain("agent_25053d10");

    expect(
      summarizeShellCommand("cd /workspace/computers/agent_25053d10", true),
    ).toEqual({ label: "Changing directory" });

    expect(summarizeShellCommand("", true)).toEqual({
      label: "Running command",
    });
  });
});
