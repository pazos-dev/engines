import { InvoiceQueries } from "@pazos-dev/billing-core";

import {
  STRESS_IDEMPOTENCY_OPERATION,
  STRESS_IDEMPOTENCY_SCOPE,
  STRESS_OUTBOX_CONSUMER,
} from "./stress-workload.mjs";

export async function stressStageSanity(db, scope, { base, seriesId, raw, queryLimit }) {
  const failures = [];
  const counters = raw.counters;
  const orders = Number(counters.orders ?? 0);
  const issued = Number(counters.issued ?? 0);
  const queries = Number(counters.queries ?? 0);
  const outboxBatches = Number(counters.outboxBatches ?? 0);
  const outboxClaimed = Number(counters.outboxClaimed ?? 0);
  const acquired = Number(counters.idempotencyAcquired ?? 0);
  const replayed = Number(counters.idempotencyReplayed ?? 0);
  if (raw.errors !== 0) {
    failures.push(`${base}: ${String(raw.errors)} errores inesperados (${raw.firstError ?? "?"})`);
  }
  if (orders < 1 || issued !== orders) {
    failures.push(`${base}: orders/issued ${String(orders)}/${String(issued)}`);
  }
  if (queries < 1 || outboxBatches < 1) {
    failures.push(`${base}: queries/outboxBatches ${String(queries)}/${String(outboxBatches)}`);
  }
  if (acquired !== 1 || replayed < 0) {
    failures.push(`${base}: idempotency acquired/replayed ${String(acquired)}/${String(replayed)}`);
  }
  const check = await db.unitOfWork.run(scope, async () => {
    const { rows } = await db.session.query(
      `select
         (select count(*)::int from billing.sales) as sales,
         (select count(*)::int from billing.sales where status = 'confirmed') as confirmed_sales,
         (select count(*)::int from billing.invoices) as invoices,
         (select count(*)::int from billing.invoices where status = 'draft') as draft_invoices,
         (select count(*)::int from billing.invoices where status = 'issued') as issued_invoices,
         (select next_number from billing.document_series where id = $1) as next_number,
         (select count(*)::int from billing.payment_obligations) as obligations,
         (select count(*)::int from billing.posting_jobs) as jobs,
         (select count(*)::int from billing.outbox_message) as outbox_messages,
         (select count(*)::int from billing.outbox_message
           where topic = 'billing.invoice-issued') as invoice_messages,
         (select count(*)::int from billing.outbox_message
           where topic = 'billing.posting-requested') as posting_messages,
         (select count(*)::int from billing.outbox_delivery where consumer = $2) as deliveries,
         (select count(*)::int from billing.outbox_delivery
           where consumer = $2 and status = 'done') as done_deliveries,
         (select count(*)::int from billing.idempotency_keys
           where operation = 'issue-invoice' and status = 'completed') as issue_keys,
         (select count(*)::int from billing.idempotency_keys
           where scope = $3 and operation = $4 and status = 'completed') as replay_keys,
         (select coalesce(sum(quantity), 0)::text from billing.source_line_usage) as usage_total`,
      [seriesId, STRESS_OUTBOX_CONSUMER, STRESS_IDEMPOTENCY_SCOPE, STRESS_IDEMPOTENCY_OPERATION],
    );
    return rows[0];
  });
  if (check.sales !== orders || check.confirmed_sales !== orders) {
    failures.push(
      `${base}: sales/confirmed ${String(check.sales)}/${String(check.confirmed_sales)} != ` +
        String(orders),
    );
  }
  if (check.invoices !== orders || check.issued_invoices !== orders || check.draft_invoices !== 0) {
    failures.push(
      `${base}: invoices/draft/issued ${String(check.invoices)}/${String(check.draft_invoices)}/` +
        `${String(check.issued_invoices)} != ${String(orders)}`,
    );
  }
  if (Number(check.next_number) !== orders + 1) {
    failures.push(`${base}: next_number ${String(check.next_number)} != ${String(orders + 1)}`);
  }
  if (check.obligations !== orders || check.jobs !== orders) {
    failures.push(
      `${base}: obligations/jobs ${String(check.obligations)}/${String(check.jobs)} != ` +
        String(orders),
    );
  }
  if (
    check.invoice_messages !== orders ||
    check.posting_messages !== orders ||
    check.outbox_messages !== orders * 2
  ) {
    failures.push(
      `${base}: outbox invoice/posting/total ${String(check.invoice_messages)}/` +
        `${String(check.posting_messages)}/${String(check.outbox_messages)} != ` +
        `${String(orders)}/${String(orders)}/${String(orders * 2)}`,
    );
  }
  if (check.deliveries !== orders * 2 || check.done_deliveries !== outboxClaimed) {
    failures.push(
      `${base}: deliveries/done ${String(check.deliveries)}/${String(check.done_deliveries)} ` +
        `!= ${String(orders * 2)}/${String(outboxClaimed)}`,
    );
  }
  if (check.issue_keys !== orders || check.replay_keys !== 1) {
    failures.push(
      `${base}: idempotency keys issue/replay ${String(check.issue_keys)}/` +
        `${String(check.replay_keys)} != ${String(orders)}/1`,
    );
  }
  if (Number(check.usage_total) !== orders) {
    failures.push(`${base}: usage ${String(check.usage_total)} != ${String(orders)}`);
  }
  const pageLimit = Math.min(queryLimit, 100);
  const page = await db.unitOfWork.run(scope, () =>
    InvoiceQueries.list(db.invoiceReader, { limit: pageLimit, status: "issued" }),
  );
  if (page.items.length !== Math.min(pageLimit, orders)) {
    failures.push(
      `${base}: query page ${String(page.items.length)} != ${String(Math.min(pageLimit, orders))}`,
    );
  } else if (page.items.some((item) => item.status !== "issued" || item.direction !== "sale")) {
    failures.push(`${base}: query page returned non-issued-sale invoice`);
  }
  return failures;
}
