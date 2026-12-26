# Skills & Learning

SupaBots runs 100% self-hosted with its embedded thread/WebSocket engine (`server/src/threads/`)
and local skill files (`skills/<category>/<slug>/SKILL.md`). Zero external cloud accounts, CLI
logins, or closed Intelligence services are required.

## Authoring Reusable Skills

Add a reusable workflow or checklist in one Markdown file:

```sh
bun run scaffold skill ops/release-checklist
```

Skills follow the `agentskills.io` frontmatter format (`name`, `description`, `allowed-tools`) and
are loaded progressively on demand so baseline Turn-1 prompts stay lean.

See [CONTRIBUTING.md](../CONTRIBUTING.md) and [docs/MASTERPLAN.md](MASTERPLAN.md) for the
self-hosted semantic memory and local skill-learning roadmap.
