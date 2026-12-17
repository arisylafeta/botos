#!/usr/bin/env node
import { main } from "./cli.js";
import { terminalPrompter } from "./prompt.js";
import { nodeRuntime } from "./runtime.js";

const code = await main(process.argv.slice(2), nodeRuntime(), {
  prompter: terminalPrompter,
});
process.exitCode = code;
