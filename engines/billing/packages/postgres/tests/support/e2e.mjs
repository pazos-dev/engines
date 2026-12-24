import { FiscalCommands } from "@pazos-dev/billing-core";

import { createFakeFiscalPort } from "../../../core/tests/support/fiscal-fakes.mjs";

export { createFakeFiscalPort };

/** Contexto del worker fiscal con el puerto externo inyectado por el host. */
export function fiscalWorkerContext(db, port) {
  return {
    reader: db.fiscalOperationReader,
    writer: db.fiscalOperationWriter,
    documents: db.fiscalDocumentNumbers,
    invoices: db.invoiceReader,
    notes: db.noteReader,
    series: db.documentSeriesReader,
    port,
  };
}

export function setFiscalRequired(db, scope, documentKind, fiscalRequired = true) {
  return db.unitOfWork.run(scope, () =>
    FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, { documentKind, fiscalRequired }),
  );
}

/**
 * Puerto de existencias que falla si se invoca: demuestra que un flujo sin efecto fisico no llama
 * a Inventory ni siquiera de forma indirecta.
 */
export function createForbiddenStock() {
  const calls = [];
  const deny = (name) => async () => {
    calls.push(name);
    throw new Error(`StockPort.${name} must not be called for this flow`);
  };
  const port = {
    reserve: deny("reserve"),
    confirm: deny("confirm"),
    release: deny("release"),
    consume: deny("consume"),
    receive: deny("receive"),
    returnCustomer: deny("returnCustomer"),
    returnSupplier: deny("returnSupplier"),
  };
  return { port, calls };
}

export async function outboxMessages(admin, companyId, topic) {
  const { rows } = await admin.query(
    `select id, topic, aggregate_id, idempotency_key, payload
       from billing.outbox_message
      where company_id = $1 and ($2::text is null or topic = $2)
      order by topic asc, id asc`,
    [companyId, topic ?? null],
  );
  return rows;
}

export function outboxTopicsFor(rows, aggregateId) {
  return rows
    .filter((row) => row.aggregate_id === aggregateId)
    .map((row) => row.topic)
    .toSorted();
}

export function fiscalOutbox(admin, companyId) {
  return outboxMessages(admin, companyId, "billing.fiscal-authorization-requested");
}
