import { PaymentPlan, PostingJobBuilder } from "@pazos-dev/billing-core";

import { measureCase } from "../support/case.mjs";
import { buildIssuedInvoiceFixture } from "../support/fixtures.mjs";

const PLAN_INSTALLMENTS = Array.from({ length: 12 }, (_, index) => ({
  dueDate: `2026-${String(index + 1).padStart(2, "0")}-15`,
}));

export const coreObligationsPosting = {
  name: "core-obligations-posting",
  needsDb: false,
  description:
    "Expansion de PaymentPlan.obligations en 12 cuotas y armado de PostingJobBuilder.fromInvoice " +
    "sobre una factura emitida con 100 o 1000 lineas, impuestos, descuentos y globales.",
  async run({ options }) {
    const cases = [];
    for (const lineCount of options.obligationLines) {
      const invoice = buildIssuedInvoiceFixture({
        id: `bench-invoice-${String(lineCount)}`,
        lineCount,
        seed: options.seed,
      });
      const source = {
        invoiceId: invoice.id,
        direction: "sale",
        partyId: invoice.counterparty.partyId,
      };
      const specs = [
        {
          name: `obligations-${String(lineCount)}`,
          params: { lines: lineCount, operation: "obligations", installments: 12 },
          run: () =>
            PaymentPlan.obligations(source, invoice.totals.total, {
              installments: PLAN_INSTALLMENTS,
            }),
        },
        {
          name: `posting-job-${String(lineCount)}`,
          params: { lines: lineCount, operation: "posting-job" },
          run: () => PostingJobBuilder.fromInvoice(invoice),
        },
      ];
      for (const spec of specs) {
        const warmupTasks = Array.from(
          { length: options.workloads.obligationsWarmup },
          () => async () => {
            spec.run();
          },
        );
        const tasks = Array.from({ length: options.workloads.obligations }, () => async () => {
          spec.run();
        });
        cases.push(
          await measureCase({
            name: spec.name,
            params: spec.params,
            concurrency: 1,
            tasks,
            warmupTasks,
          }),
        );
      }
    }
    return { cases, sanityFailures: [] };
  },
};
