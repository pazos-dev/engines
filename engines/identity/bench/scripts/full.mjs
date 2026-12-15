import { CryptoTokenGenerator, ScryptPasswordHasher } from "@pazos-dev/identity-node";

import { helpText, parseArgs, resolveOptions, UsageError } from "../src/config.mjs";
import { runPgScenario } from "../src/pg-runner.mjs";

try {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.help) {
    console.log(helpText("full"));
  } else {
    await runPgScenario({
      mode: "full (core + PostgreSQL + ScryptPasswordHasher/CryptoTokenGenerator reales)",
      config: resolveOptions(parsed),
      crypto: {
        label:
          "ScryptPasswordHasher (default N=32768,r=8,p=1, maxConcurrency=4) + CryptoTokenGenerator reales",
        seedTokens: new CryptoTokenGenerator(),
        make: () => ({
          hasher: new ScryptPasswordHasher({ maxConcurrency: 4 }),
          tokens: new CryptoTokenGenerator(),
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
