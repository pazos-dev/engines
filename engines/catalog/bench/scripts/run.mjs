// Entrypoint del bench de servicios. Verifica `dist/` antes de importar el motor
// compilado para dar un mensaje claro si falta `pnpm build`.
import { existsSync } from "node:fs";

import { UsageError, help, parseArgs } from "../src/args.mjs";

async function main(argv) {
  let options;

  try {
    options = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\n${help()}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (options.help) {
    console.log(help());
    return;
  }

  if (!existsSync(new URL("../../dist/index.js", import.meta.url))) {
    console.error(
      'falta dist/ del motor compilado: corre "pnpm build" en engines/catalog antes del bench',
    );
    process.exitCode = 1;
    return;
  }

  const { runBench } = await import("../src/run.mjs");
  const { failures } = await runBench(options);

  process.exitCode = failures.length > 0 ? 1 : 0;
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
