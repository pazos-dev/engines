import { helpText, parseArgs, resolveOptions, UsageError } from "../src/config.mjs";
import { runCoreScenario } from "../src/core-runner.mjs";

try {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.help) {
    console.log(helpText("core"));
  } else {
    await runCoreScenario(resolveOptions(parsed));
  }
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`error: ${error.message}`);
    process.exitCode = 2;
  } else {
    throw error;
  }
}
