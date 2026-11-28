#!/usr/bin/env node
import { commands, help } from './commands/index.ts';

async function main(): Promise<void> {
  const [name = 'help', ...rest] = process.argv.slice(2).filter((a) => a !== '--live');
  const cmd = commands[name];
  if (!cmd) {
    console.error(`unknown command: ${name}\n`);
    help();
    process.exit(2);
  }
  const code = await cmd.run(rest);
  if (typeof code === 'number') process.exitCode = code;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack : e);
  process.exit(1);
});
