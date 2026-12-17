import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

/** The wizard's questions, behind an interface so tests can answer them. */
export interface Prompter {
  ask(question: string, fallback?: string): Promise<string>;
  /** Like `ask`, without echoing what is typed. */
  secret(question: string): Promise<string>;
  choose(
    question: string,
    options: string[],
    fallbackIndex?: number,
  ): Promise<number>;
  confirm(question: string, fallback: boolean): Promise<boolean>;
  close(): void;
}

export function terminalPrompter(): Prompter {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });

  const ask = async (question: string, fallback?: string) => {
    const hint = fallback ? ` [${fallback}]` : "";
    const answer = (await rl.question(`${question}${hint}: `)).trim();
    return answer === "" ? (fallback ?? "") : answer;
  };

  return {
    ask,
    async secret(question) {
      process.stdout.write(`${question} (input hidden): `);
      muted = true;
      try {
        return (await rl.question("")).trim();
      } finally {
        muted = false;
        process.stdout.write("\n");
      }
    },
    async choose(question, options, fallbackIndex = 0) {
      process.stdout.write(`\n${question}\n`);
      options.forEach((option, i) => {
        process.stdout.write(`  ${i + 1}) ${option}\n`);
      });
      for (;;) {
        const answer = await ask("Choose", String(fallbackIndex + 1));
        const index = Number(answer) - 1;
        if (Number.isInteger(index) && index >= 0 && index < options.length)
          return index;
        process.stdout.write(`  Enter a number from 1 to ${options.length}.\n`);
      }
    },
    async confirm(question, fallback) {
      const answer = (
        await ask(`${question} (${fallback ? "Y/n" : "y/N"})`)
      ).toLowerCase();
      if (answer === "") return fallback;
      return answer === "y" || answer === "yes";
    },
    close: () => rl.close(),
  };
}
