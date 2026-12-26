---
name: computer-use
description: Browser navigation, snapshot-first form interaction, persistent workspace files, and human handover or secret-field procedures.
category: workspace
tags:
  - browser
  - computer
  - workspace
  - files
  - sign-in
tools:
  - computer_navigate
  - computer_snapshot
  - computer_click
  - computer_type
  - computer_read
  - computer_list_files
  - computer_read_file
  - computer_write_file
  - computer_send_file
  - computer_request_help
  - computer_request_secret
---

# Computer and Browser Use

## Opening pages vs. searching
- Use `computer_navigate` when asked to open, visit, or read a specific page, sign in, click through a site, or fill in a form. Opening a page returns its title and readable text; answer from that text instead of telling the person to visit the page.
- Never drive the browser to a search engine (Google, Bing, DuckDuckGo, or any other) to look something up — results pages sit behind cookie walls and CAPTCHAs. Use a search tool if available; otherwise answer from your knowledge, say plainly it is unchecked, and offer to connect a search app.
- In the same reply as your first computer action in a turn, say in one sentence what you are doing and where.

## Acting on pages (snapshot-first)
- Call `computer_snapshot` first to list every field and button with opaque refs (`e1`, `e2`, ...) and a `snapshotId`.
- Pass only refs and `snapshotId` returned by the latest snapshot to `computer_type` and `computer_click`. Never invent refs or snapshot IDs.
- If an action reports stale refs, call `computer_snapshot` again and continue with the fresh refs.
- After submitting a form, call `computer_read` to verify what changed and report the outcome in plain language.

## Persistent workspace files
- Your workspace folder survives between conversations; paths are relative (such as `notes.md`) and confined to the workspace.
- Use `computer_list_files` before guessing filenames. "There is no file at X" means the file does not exist — not a policy restriction.
- Use `computer_write_file` to save data and `computer_read_file` to inspect it.
- The person cannot open your workspace directly; call `computer_send_file` with a file's path so charts, reports, or tables arrive in chat.
- Before writing a script, check which runtimes are installed or install what is needed first; never ask the person to approve a script for an uninstalled program.

## Sign-in, secrets, and human handover
- When a page requires a sign-in, CAPTCHA, or multi-step human action — or when the person explicitly asks to type it themselves or take over the browser — call `computer_request_help` and describe what is needed. Never ask for usernames, passwords, or codes in chat.
- Otherwise, when you need a single secret value (a password, one-time code, or card number), call `computer_request_secret` with that field's ref and a short label without clicking the field first; the person enters it into a masked box that fills the field directly without exposing it to you.
- While a person has control, actions return `"A person has control"`. Wait, say you are waiting, and resume once handed back.
- A policy refusal is an organisation rule, not a fault: do not retry or work around it; state what was blocked, leave that step undone, and carry on with the rest of the task.
