import { InvoiceQueries } from "@pazos-dev/billing-core";

import { createPrng } from "../prng.mjs";
import { measureCase } from "../support/case.mjs";
import { scopeFor } from "../support/pg-fixtures.mjs";

const INVOICE_COLUMNS = [
  "company_id",
  "id",
  "direction",
  "status",
  "revision",
  "party_id",
  "counterparty",
  "currency_code",
  "currency_scale",
  "prices_include_taxes",
  "issuer_snapshot",
  "supplier_voucher",
  "issued_at",
  "accounting_date",
];
const LINE_COLUMNS = [
  "company_id",
  "invoice_id",
  "line_id",
  "position",
  "kind",
  "quantity",
  "line_data",
];
const SOURCE_COLUMNS = [
  "company_id",
  "invoice_id",
  "invoice_line_id",
  "source_type",
  "source_id",
  "source_line_id",
  "quantity",
  "allocation",
];

function moneyJson(minorUnits) {
  return { minorUnits: String(minorUnits), currency: { code: "UYU", scale: 2 } };
}

function lineData(price) {
  return {
    kind: "service",
    sellableId: "svc-1",
    description: null,
    price: {
      applied: moneyJson(price),
      sourceAmount: moneyJson(price),
      kind: "reference",
      reference: { source: "list", referenceId: "list-1", validity: null },
      override: null,
      conversion: null,
    },
    lineDiscount: null,
    taxes: [],
    stockEffect: null,
  };
}

function allocation(price) {
  return {
    currency: { code: "UYU", scale: 2 },
    quantity: "1",
    lineDiscount: moneyJson(0),
    globalDiscount: moneyJson(0),
    net: moneyJson(price),
    taxes: [],
  };
}

async function insertRows(session, table, columns, rows) {
  if (rows.length === 0) return;
  const params = [];
  const tuples = [];
  for (const row of rows) {
    const parts = row.map((value) => {
      params.push(value);
      return `$${String(params.length)}`;
    });
    tuples.push(`(${parts.join(", ")})`);
  }
  await session.query(
    `insert into ${table} (${columns.join(", ")}) values ${tuples.join(", ")}`,
    params,
  );
}

async function seedDataset(db, scope, companyId, size, seed) {
  const prng = createPrng(seed);
  const batchSize = 200;
  await db.unitOfWork.run(scope, async () => {
    for (let start = 0; start < size; start += batchSize) {
      const end = Math.min(size, start + batchSize);
      const invoiceRows = [];
      const lineRows = [];
      const sourceRows = [];
      const issuedIds = [];
      for (let index = start; index < end; index += 1) {
        const id = `inv-${String(index).padStart(6, "0")}`;
        const direction = index % 5 === 0 ? "purchase" : "sale";
        const issued = index % 3 === 0;
        const partyId = `party-${String(index % 10)}`;
        const counterparty = JSON.stringify({
          partyId,
          name: `Party ${partyId}`,
          taxId: null,
          taxCondition: null,
          address: null,
        });
        const issuerSnapshot = JSON.stringify({ taxId: "RUT-1", name: "Issuer SA" });
        const supplierVoucher =
          direction === "purchase"
            ? JSON.stringify({ typeCode: "INV", series: "P", number: String(index) })
            : null;
        const price = 1000 + prng.int(0, 400);
        invoiceRows.push([
          companyId,
          id,
          direction,
          "draft",
          1,
          partyId,
          counterparty,
          "UYU",
          2,
          false,
          issuerSnapshot,
          supplierVoucher,
          null,
          null,
        ]);
        if (issued) issuedIds.push(id);
        lineRows.push([companyId, id, "il-1", 0, "service", "1", JSON.stringify(lineData(price))]);
        sourceRows.push([
          companyId,
          id,
          "il-1",
          direction,
          `${direction}-${String(index)}`,
          "l1",
          "1",
          JSON.stringify(allocation(price)),
        ]);
      }
      await insertRows(db.session, "billing.invoices", INVOICE_COLUMNS, invoiceRows);
      await insertRows(db.session, "billing.invoice_lines", LINE_COLUMNS, lineRows);
      await insertRows(db.session, "billing.invoice_line_sources", SOURCE_COLUMNS, sourceRows);
      for (let offset = 0; offset < issuedIds.length; offset += 500) {
        await db.session.query(
          `update billing.invoices
              set status = 'issued', issued_at = '2026-01-15T12:00:00.000Z',
                  accounting_date = '2026-01-15'
            where id = any($1::text[])`,
          [issuedIds.slice(offset, offset + 500)],
        );
      }
    }
  });
}

function querySpecs(limit, midId) {
  return [
    { name: "status-issued", query: { limit, status: "issued" } },
    { name: "party-3", query: { limit, partyId: "party-3" } },
    {
      name: "purchase-issued",
      query: { limit, direction: "purchase", status: "issued" },
    },
    {
      name: "keyset-issued-after-middle",
      query: { limit, status: "issued", after: midId },
    },
  ];
}

export const pgQueries = {
  name: "pg-queries",
  needsDb: true,
  description:
    "Consultas CQRS keyset con filtros (estado, tercero, direccion y cursor) sobre datasets " +
    "sinteticos de 1k y 10k facturas emitidas/borrador con lineas y fuentes persistidas.",
  async run({ options, runIndex, db, monitor }) {
    const cases = [];
    const sanityFailures = [];
    for (const size of options.datasets) {
      const companyId = `bench-queries-r${String(runIndex + 1)}-s${String(size)}`;
      const scope = scopeFor(companyId);
      await seedDataset(db, scope, companyId, size, options.seed);
      const countRow = await db.unitOfWork.run(scope, async () => {
        const { rows } = await db.session.query(
          "select count(*)::int as count from billing.invoices",
        );
        return rows[0];
      });
      if (countRow.count !== size) {
        sanityFailures.push(
          `queries s${String(size)}: seeded ${String(countRow.count)} != ${String(size)}`,
        );
      }
      const midId = `inv-${String(Math.floor(size / 2)).padStart(6, "0")}`;
      for (const spec of querySpecs(options.queryLimit, midId)) {
        const warmupTasks = Array.from(
          { length: options.workloads.queryWarmup },
          () => async () => {
            await db.unitOfWork.run(scope, () => InvoiceQueries.list(db.invoiceReader, spec.query));
          },
        );
        const firstPage = await db.unitOfWork.run(scope, () =>
          InvoiceQueries.list(db.invoiceReader, spec.query),
        );
        if (firstPage.items.length === 0) {
          sanityFailures.push(`queries s${String(size)}/${spec.name}: empty filtered page`);
        }
        const tasks = Array.from({ length: options.workloads.queries }, () => async () => {
          await db.unitOfWork.run(scope, () => InvoiceQueries.list(db.invoiceReader, spec.query));
        });
        const raw = await measureCase({
          name: `dataset=${String(size)}/${spec.name}`,
          params: {
            datasetSize: size,
            query: spec.name,
            limit: options.queryLimit,
          },
          concurrency: options.queryConcurrency,
          monitor,
          tasks,
          warmupTasks,
        });
        cases.push(raw);
      }
    }
    return { cases, sanityFailures };
  },
};
