import { CommercialCalculation } from "@pazos-dev/billing-core";

import { createPrng } from "../prng.mjs";
import { measureCase } from "../support/case.mjs";
import { buildCalcInput, generateCalcLines } from "../support/fixtures.mjs";

export const coreCalculation = {
  name: "core-calculation",
  needsDb: false,
  description:
    "Calculo comercial exacto con CommercialCalculation.calculate: lineas variables, dos impuestos, " +
    "descuento de linea y descuento global repartido; matriz lineas x inclusivo/exclusivo x " +
    "per-line/per-tax.",
  async run({ options }) {
    const cases = [];
    for (const linesCount of options.lines) {
      const lines = generateCalcLines(createPrng(options.seed), linesCount);
      for (const pricesIncludeTaxes of [false, true]) {
        for (const taxTiming of ["per-line", "per-tax"]) {
          const input = buildCalcInput(lines, { pricesIncludeTaxes, taxTiming });
          const name =
            `lines=${String(linesCount)}/` +
            `${pricesIncludeTaxes ? "inclusive" : "exclusive"}/${taxTiming}`;
          const warmupTasks = Array.from(
            { length: options.workloads.coreWarmup },
            () => async () => {
              CommercialCalculation.calculate(input);
            },
          );
          const tasks = Array.from({ length: options.workloads.core }, () => async () => {
            CommercialCalculation.calculate(input);
          });
          cases.push(
            await measureCase({
              name,
              params: { lines: linesCount, pricesIncludeTaxes, taxTiming },
              concurrency: 1,
              tasks,
              warmupTasks,
            }),
          );
        }
      }
    }
    return { cases, sanityFailures: [] };
  },
};
