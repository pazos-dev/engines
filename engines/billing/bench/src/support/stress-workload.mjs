import {
  DocumentSeriesCommands,
  InvoiceCommands,
  InvoiceQueries,
  SaleCommands,
} from "@pazos-dev/billing-core";

import { UYU, dec, money, standardTaxes } from "./fixtures.mjs";
import { issuanceContext } from "./pg-fixtures.mjs";

const OPERATIONS = Object.freeze(["order", "query", "outbox", "idempotency"]);
export const STRESS_OUTBOX_CONSUMER = "bench-stress-consumer";
export const STRESS_IDEMPOTENCY_SCOPE = "bench";
export const STRESS_IDEMPOTENCY_OPERATION = "idempotency-replay";
const IDEMPOTENCY_FINGERPRINT = "fp-fixed";
export const STRESS_WARMUP_SECONDS = 1;
const EMPTY_BACKOFF_MS = 5;

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function createStressState(prefix) {
  return {
    nextOrder: 0,
    sampleIssuedId: null,
    queryCursor: 0,
    idempotencyKey: `${prefix}-idempotency-key`,
  };
}

export async function registerStressSeries(db, scope, seriesId) {
  await db.unitOfWork.run(scope, () =>
    DocumentSeriesCommands.register(db.documentSeriesWriter, {
      id: seriesId,
      documentType: "sale-invoice",
      seriesCode: "B",
      numbering: "internal",
    }),
  );
}

async function runOrderFlow(db, scope, prefix, seriesId, seq) {
  const saleId = `${prefix}-sale-${String(seq)}`;
  const invoiceId = `${prefix}-inv-${String(seq)}`;
  return db.unitOfWork.run(scope, async () => {
    const created = await SaleCommands.create(db.saleWriter, {
      id: saleId,
      counterparty: { partyId: "party-1", name: "ACME" },
      currency: UYU,
      pricesIncludeTaxes: false,
      lines: [
        {
          lineId: "l1",
          kind: "service",
          sellableId: "svc-1",
          quantity: dec("1"),
          unitPrice: {
            kind: "reference",
            source: "list",
            referenceId: "list-1",
            referencePrice: money("10.00"),
          },
          taxes: standardTaxes(),
        },
      ],
    });
    await SaleCommands.confirm(db.saleReader, db.saleWriter, null, {
      saleId: created.id,
      expectedRevision: created.revision,
    });
    await InvoiceCommands.createDraft(
      db.invoiceWriter,
      db.saleReader,
      db.purchaseReader,
      db.documentSeriesReader,
      db.sourceUsageStore,
      {
        id: invoiceId,
        direction: "sale",
        counterparty: { partyId: "party-1", name: "ACME" },
        currency: UYU,
        pricesIncludeTaxes: false,
        issuerSnapshot: { taxId: "RUT-1", name: "Issuer SA" },
        seriesId,
        lines: [
          {
            lineId: "l1",
            sources: [
              {
                sourceType: "sale",
                sourceId: saleId,
                sourceLineId: "l1",
                quantity: dec("1"),
              },
            ],
          },
        ],
      },
    );
    const issued = await InvoiceCommands.issueInvoice(issuanceContext(db), invoiceId, {
      idempotencyKey: `${prefix}-issue-key-${String(seq)}`,
      paymentPlan: { dueDate: "2026-04-01" },
    });
    // El host agrega entregas para los mensajes que generan emision y posting (factId compuesto).
    const { rows: messages } = await db.session.query(
      "select id from billing.outbox_message where aggregate_id in ($1, $2) order by id asc",
      [invoiceId, `sale-invoice:${invoiceId}`],
    );
    for (const message of messages) {
      await db.outbox.addDelivery({
        messageId: message.id,
        consumer: STRESS_OUTBOX_CONSUMER,
      });
    }
    return issued.id;
  });
}

async function runQuery(db, scope, limit, state, prefix) {
  const specs = [
    { limit, status: "issued" },
    { limit, direction: "sale", status: "issued" },
    { limit, partyId: "party-1", status: "issued" },
    { limit, status: "issued", after: state.sampleIssuedId ?? `${prefix}-` },
  ];
  const spec = specs[state.queryCursor % specs.length];
  state.queryCursor += 1;
  return db.unitOfWork.run(scope, () => InvoiceQueries.list(db.invoiceReader, spec));
}

async function runOutbox(db, scope, workerLabel, batchSize) {
  return db.unitOfWork.run(scope, async () => {
    const claimed = await db.outbox.claim({
      consumer: STRESS_OUTBOX_CONSUMER,
      worker: workerLabel,
      limit: batchSize,
      leaseMs: 60000,
      maxAttempts: 5,
    });
    for (const delivery of claimed) {
      const done = await db.outbox.markDone({
        messageId: delivery.messageId,
        consumer: delivery.consumer,
        claimId: delivery.claimId,
      });
      if (!done) throw new Error("outbox markDone lost claim");
    }
    return claimed.length;
  });
}

async function runIdempotency(db, scope, key) {
  return db.unitOfWork.run(scope, async () => {
    const claim = await db.idempotency.claim({
      scope: STRESS_IDEMPOTENCY_SCOPE,
      operation: STRESS_IDEMPOTENCY_OPERATION,
      key,
      fingerprint: IDEMPOTENCY_FINGERPRINT,
    });
    if (claim.status === "replayed") return "replayed";
    const completed = await db.idempotency.complete({
      scope: STRESS_IDEMPOTENCY_SCOPE,
      operation: STRESS_IDEMPOTENCY_OPERATION,
      key,
      claimId: claim.claimId,
      resultRef: "result-1",
      result: { ok: true },
    });
    if (!completed) throw new Error("idempotency complete lost its claim");
    return "acquired";
  });
}

export function buildStressWorker({
  db,
  scope,
  prefix,
  seriesId,
  state,
  seconds,
  batchSize,
  queryLimit,
}) {
  return async ({ measure, count }, workerIndex) => {
    const deadline = process.hrtime.bigint() + BigInt(seconds) * 1_000_000_000n;
    let iteration = 0;
    while (process.hrtime.bigint() < deadline) {
      const operation = OPERATIONS[(workerIndex + iteration) % OPERATIONS.length];
      iteration += 1;
      if (operation === "order") {
        const seq = state.nextOrder;
        state.nextOrder += 1;
        const outcome = await measure(() => runOrderFlow(db, scope, prefix, seriesId, seq));
        if (outcome.ok) {
          state.sampleIssuedId ??= outcome.value;
          count("orders", 1);
          count("issued", 1);
        }
        continue;
      }
      if (operation === "query") {
        const outcome = await measure(() => runQuery(db, scope, queryLimit, state, prefix));
        if (outcome.ok) count("queries", 1);
        continue;
      }
      if (operation === "outbox") {
        const outcome = await measure(() =>
          runOutbox(db, scope, `${prefix}-outbox-w${String(workerIndex)}`, batchSize),
        );
        if (!outcome.ok) continue;
        count("outboxBatches", 1);
        count("outboxClaimed", outcome.value);
        if (outcome.value === 0) {
          count("outboxEmpty", 1);
          await delay(EMPTY_BACKOFF_MS);
        }
        continue;
      }
      const outcome = await measure(() => runIdempotency(db, scope, state.idempotencyKey));
      if (!outcome.ok) continue;
      if (outcome.value === "acquired") count("idempotencyAcquired", 1);
      else count("idempotencyReplayed", 1);
    }
  };
}
