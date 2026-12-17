// Entrada del playground local de servicios: valida flags, exige dist/ y escucha.
import { existsSync } from "node:fs";

import { UsageError, help, parseArgs } from "./src/args.mjs";

const DIST_ENTRY = new URL("../dist/index.js", import.meta.url);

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

  if (!existsSync(DIST_ENTRY)) {
    console.error(
      'falta dist/ del motor compilado: corre "pnpm build" en engines/catalog antes de levantar la UI',
    );
    process.exitCode = 1;
    return;
  }

  const { createUiServer } = await import("./src/server.mjs");
  let started;

  try {
    started = await createUiServer(options);
  } catch (error) {
    console.error(`no se pudo iniciar la UI: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const { server, manager } = started;
  const backend = manager.current;
  const catalog = backend.catalogName === undefined ? "" : ` · catálogo ${backend.catalogName}`;
  console.log(`Catalog · Servicios · Playground en http://127.0.0.1:${options.port}`);
  console.log(
    `Backend ${backend.name} · compañía ${backend.company}${catalog}. Ctrl+C para salir.`,
  );

  let closing = false;
  const shutdown = () => {
    if (closing) {
      return;
    }
    closing = true;
    server.close(() => {
      manager.close().finally(() => process.exit(0));
    });
    server.closeAllConnections();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
