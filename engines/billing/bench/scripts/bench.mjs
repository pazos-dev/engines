import { helpText, parseArgs, resolveOptions, UsageError } from "../src/args.mjs";
import { runBench } from "../src/runner.mjs";

try {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(helpText());
  } else {
    process.exitCode = await runBench(resolveOptions(parsed));
  }
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`error: ${error.message}`);
    process.exitCode = 2;
  } else {
    throw error;
  }
}
