import { helpText, parseArgs, resolveOptions, UsageError } from "../src/config.mjs";
import { createFastHasher, createFastTokens } from "../src/fakes.mjs";
import { runPgScenario } from "../src/pg-runner.mjs";

try {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.help) {
    console.log(helpText("postgres"));
  } else {
    await runPgScenario({
      mode: "postgres (adaptador PostgreSQL real, hasher y tokens baratos)",
      config: resolveOptions(parsed),
      crypto: {
        label: "hasher y tokens baratos (sin scrypt real)",
        seedTokens: createFastTokens("seed-pg"),
        make: (instanceIndex) => ({
          hasher: createFastHasher(),
          tokens: createFastTokens(`pg-${instanceIndex}`),
        }),
      },
    });
  }
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`error: ${error.message}`);
    process.exitCode = 2;
  } else {
    throw error;
  }
}
