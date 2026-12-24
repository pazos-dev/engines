import { measureCase } from "../support/case.mjs";
import { issueSaleInvoice, scopeFor, seedIssuanceCase } from "../support/pg-fixtures.mjs";

const CONFLICT = ["InvoiceSourceQuantityExceededError"];

export const pgSourceConsumption = {
  name: "pg-source-consumption",
  needsDb: true,
  description:
    "Facturacion parcial concurrente sobre una misma linea de venta confirmada: cupo al 60% de " +
    "las facturas intentadas, locks de consumo acumulado y rechazos esperados por exceder el cupo.",
  async run({ options, runIndex, db, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const iterations = options.workloads.source;
    const capacity = iterations > 1 ? Math.max(1, Math.floor(iterations * 0.6)) : 1;
    const expectedConflicts = iterations - capacity;
    for (const workers of options.workers) {
      const base = `source-r${String(runIndex + 1)}-w${String(workers)}`;
      const warmCount =
        options.workloads.pgWarmup === 0 ? 0 : Math.max(options.workloads.pgWarmup, workers);
      let warmTasks = [];
      if (warmCount > 0) {
        const warmScope = scopeFor(`bench-${base}-warm`);
        const warm = await seedIssuanceCase(db, warmScope, {
          prefix: `${base}-warm`,
          invoices: warmCount,
          capacity: warmCount,
          seriesRangeTo: warmCount,
        });
        warmTasks = warm.invoiceIds.map((invoiceId, index) => async () => {
          await issueSaleInvoice(db, warmScope, invoiceId, `${base}-warm-key-${String(index)}`);
        });
      }
      const scope = scopeFor(`bench-${base}`);
      const seed = await seedIssuanceCase(db, scope, {
        prefix: base,
        invoices: iterations,
        capacity,
        seriesRangeTo: iterations,
      });
      const tasks = seed.invoiceIds.map((invoiceId, index) => async () => {
        await issueSaleInvoice(db, scope, invoiceId, `${base}-key-${String(index)}`);
      });
      const raw = await measureCase({
        name: `workers=${String(workers)}`,
        params: { workers, invoices: iterations, capacity, conflictsExpected: expectedConflicts },
        concurrency: workers,
        conflictNames: CONFLICT,
        monitor,
        tasks,
        warmupTasks: warmTasks,
      });
      const check = await db.unitOfWork.run(scope, async () => {
        const { rows } = await db.session.query(
          `select
             (select count(*)::int from billing.invoices where status = 'issued') as issued,
             (select next_number from billing.document_series where id = $1) as next_number,
             (select quantity::text from billing.source_line_usage
               where source_id = $2 and source_line_id = 'l1') as usage`,
          [seed.seriesId, seed.saleId],
        );
        return rows[0];
      });
      if (check.issued !== capacity) {
        sanityFailures.push(`${base}: issued ${String(check.issued)} != ${String(capacity)}`);
      }
      if (Number(check.next_number) !== capacity + 1) {
        sanityFailures.push(
          `${base}: next_number ${String(check.next_number)} != ${String(capacity + 1)}`,
        );
      }
      if (check.usage !== String(capacity)) {
        sanityFailures.push(`${base}: usage ${String(check.usage)} != ${String(capacity)}`);
      }
      if (raw.conflicts !== expectedConflicts) {
        sanityFailures.push(
          `${base}: conflicts ${String(raw.conflicts)} != ${String(expectedConflicts)}`,
        );
      }
      cases.push(raw);
    }
    return { cases, sanityFailures };
  },
};
