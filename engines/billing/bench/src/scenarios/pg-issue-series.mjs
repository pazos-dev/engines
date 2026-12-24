import { measureCase } from "../support/case.mjs";
import { issueSaleInvoice, scopeFor, seedIssuanceCase } from "../support/pg-fixtures.mjs";

export const pgIssueSeries = {
  name: "pg-issue-series",
  needsDb: true,
  description:
    "Emision concurrente de facturas sobre una misma serie interna (lock y consumo de origen) " +
    "con trabajadores 1/4/16; cada emision es atomica con obligaciones, posting job y outbox.",
  async run({ options, runIndex, db, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const iterations = options.workloads.issue;
    for (const workers of options.workers) {
      const base = `issue-r${String(runIndex + 1)}-w${String(workers)}`;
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
        capacity: iterations,
        seriesRangeTo: iterations,
      });
      const tasks = seed.invoiceIds.map((invoiceId, index) => async () => {
        await issueSaleInvoice(db, scope, invoiceId, `${base}-key-${String(index)}`);
      });
      const raw = await measureCase({
        name: `workers=${String(workers)}`,
        params: { workers, invoices: iterations, series: "internal" },
        concurrency: workers,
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
               where source_id = $2 and source_line_id = 'l1') as usage,
             (select count(*)::int from billing.payment_obligations) as obligations,
             (select count(*)::int from billing.posting_jobs) as jobs,
             (select count(*)::int from billing.idempotency_keys
               where operation = 'issue-invoice') as keys`,
          [seed.seriesId, seed.saleId],
        );
        return rows[0];
      });
      if (check.issued !== iterations) {
        sanityFailures.push(`${base}: issued ${String(check.issued)} != ${String(iterations)}`);
      }
      if (Number(check.next_number) !== iterations + 1) {
        sanityFailures.push(
          `${base}: next_number ${String(check.next_number)} != ${String(iterations + 1)}`,
        );
      }
      if (check.usage !== String(iterations)) {
        sanityFailures.push(`${base}: usage ${String(check.usage)} != ${String(iterations)}`);
      }
      if (
        check.obligations !== iterations ||
        check.jobs !== iterations ||
        check.keys !== iterations
      ) {
        sanityFailures.push(
          `${base}: obligations/jobs/keys ${String(check.obligations)}/` +
            `${String(check.jobs)}/${String(check.keys)} != ${String(iterations)}`,
        );
      }
      cases.push(raw);
    }
    return { cases, sanityFailures };
  },
};
