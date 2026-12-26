## Summary

<!-- What does this PR change, and why? Link any related issue. -->

## Extension & Architecture Locality

- [ ] **Zero boot-file edits for extensions:** Adding a Tool, Background Agent, Action Card, Skill, or Provider touches only its 1-file manifest (+ co-located test) and compiled barrel via `bun run sync:registries`.
- [ ] **Layer & cycle purity:** No circular imports, no `db/schema` upward imports, no `transport -> db` direct queries, no new `: any` / `as any` / `as never` / `as unknown as` / `@ts-ignore`.
- [ ] **File size ceiling:** All new/modified non-test source files stay `<= 500 LOC` (warn `> 350 LOC`).

## Multi-Replica & Security Invariants

Answer even when the answer is "none":

- [ ] **New state that outlives a request?** Lives in Postgres (never an in-memory `Map`/`Set` across replicas).
- [ ] **Tool & route boundaries:** Every acting tool goes through the single `beforeToolCall`/`afterToolCall` chokepoint; every route declares an explicit `trustTier`; refusals and failures write audit rows.
- [ ] **Secrets & SSRF:** Zero secrets committed or logged; outbound URLs use canonical `safeFetch`.
- [ ] **Migrations:** No committed `server/drizzle/*.sql` files were modified; any new migration is expand-and-contract.

## Verification Proof

```sh
bun run sync:registries --check
bun run scorecard:check
bun run lint
bun run typecheck
bun run test:offline
```

<!-- Paste command outcomes and screenshots (if UI changed). -->
