import { Invoice } from "@pazos-dev/billing-core";
import type {
  InvoiceDirection,
  InvoiceFilter,
  InvoiceInsertion,
  InvoiceReader,
  InvoiceUpdateOutcome,
  InvoiceWriter,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import {
  decodeCurrency,
  decodeDirection,
  decodeParty,
  encodeParty,
} from "../sales/document-codec.js";
import {
  decodeIssuerSnapshot,
  decodeSupplierVoucher,
  encodeIssuerSnapshot,
  encodeSupplierVoucher,
} from "./invoice-codec.js";
import { loadInvoiceLines, writeInvoiceLines } from "./invoice-lines.js";

interface InvoiceRow {
  readonly id: string;
  readonly direction: string;
  readonly status: string;
  readonly revision: number;
  readonly counterparty: unknown;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly prices_include_taxes: boolean;
  readonly issuer_snapshot: unknown;
  readonly series_id: string | null;
  readonly supplier_voucher: unknown;
}

const INVOICE_COLUMNS = `id, direction, status, revision, counterparty, currency_code,
  currency_scale, prices_include_taxes, issuer_snapshot, series_id, supplier_voucher`;

/** Repositorio Postgres de borradores de factura con revision optimista y fuentes N:M. */
export class PgInvoiceStore implements InvoiceReader, InvoiceWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(invoice: Invoice): Promise<InvoiceInsertion> {
    const scope = this.#session.requireScope();
    try {
      await this.#session.query(
        `insert into billing.invoices
           (company_id, id, direction, status, revision, party_id, counterparty,
            currency_code, currency_scale, prices_include_taxes, issuer_snapshot,
            series_id, supplier_voucher)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12, $13::jsonb)`,
        [
          scope.companyId,
          invoice.id,
          invoice.direction,
          invoice.status,
          invoice.revision,
          invoice.counterparty.partyId,
          JSON.stringify(encodeParty(invoice.counterparty)),
          invoice.currency.code,
          invoice.currency.scale,
          invoice.pricesIncludeTaxes,
          JSON.stringify(encodeIssuerSnapshot(invoice.issuerSnapshot)),
          invoice.seriesId,
          invoice.supplierVoucher === null
            ? null
            : JSON.stringify(encodeSupplierVoucher(invoice.supplierVoucher)),
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, "invoices_pkey")) {
        return { status: "idTaken" };
      }
      if (isUniqueViolation(error, "invoices_supplier_voucher_unique")) {
        return { status: "duplicateSupplierVoucher" };
      }
      throw error;
    }
    await writeInvoiceLines(this.#session, scope.companyId, invoice);
    return { status: "inserted" };
  }

  async update(invoice: Invoice, expectedRevision: number): Promise<InvoiceUpdateOutcome> {
    const scope = this.#session.requireScope();
    let updated;
    try {
      updated = await this.#session.query(
        `update billing.invoices
            set status = $4,
                revision = $5,
                party_id = $6,
                counterparty = $7::jsonb,
                currency_code = $8,
                currency_scale = $9,
                prices_include_taxes = $10,
                issuer_snapshot = $11::jsonb,
                series_id = $12,
                supplier_voucher = $13::jsonb,
                updated_at = now()
          where company_id = $1 and id = $2 and revision = $3`,
        [
          scope.companyId,
          invoice.id,
          expectedRevision,
          invoice.status,
          invoice.revision,
          invoice.counterparty.partyId,
          JSON.stringify(encodeParty(invoice.counterparty)),
          invoice.currency.code,
          invoice.currency.scale,
          invoice.pricesIncludeTaxes,
          JSON.stringify(encodeIssuerSnapshot(invoice.issuerSnapshot)),
          invoice.seriesId,
          invoice.supplierVoucher === null
            ? null
            : JSON.stringify(encodeSupplierVoucher(invoice.supplierVoucher)),
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, "invoices_supplier_voucher_unique")) {
        return "duplicateSupplierVoucher";
      }
      throw error;
    }
    if ((updated.rowCount ?? 0) !== 1) {
      const exists = await this.#session.query(
        "select 1 from billing.invoices where company_id = $1 and id = $2",
        [scope.companyId, invoice.id],
      );
      return (exists.rowCount ?? 0) === 0 ? "notFound" : "revisionConflict";
    }
    await this.#session.query(
      "delete from billing.invoice_line_sources where company_id = $1 and invoice_id = $2",
      [scope.companyId, invoice.id],
    );
    await this.#session.query(
      "delete from billing.invoice_lines where company_id = $1 and invoice_id = $2",
      [scope.companyId, invoice.id],
    );
    await writeInvoiceLines(this.#session, scope.companyId, invoice);
    return "updated";
  }

  async findById(id: string): Promise<Invoice | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<InvoiceRow>(
      `select ${INVOICE_COLUMNS} from billing.invoices where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await loadInvoiceLines(this.#session, [row.id]);
    return mapInvoice(row, lines.get(row.id) ?? []);
  }

  async list(
    filter: InvoiceFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly Invoice[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${values.length}`);
    }
    if (filter.status !== undefined) {
      values.push(filter.status);
      conditions.push(`status = $${values.length}`);
    }
    if (filter.direction !== undefined) {
      values.push(filter.direction);
      conditions.push(`direction = $${values.length}`);
    }
    if (filter.partyId !== undefined) {
      values.push(filter.partyId);
      conditions.push(`party_id = $${values.length}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<InvoiceRow>(
      `select ${INVOICE_COLUMNS} from billing.invoices
       ${where}
       order by id asc
       limit $${values.length}`,
      values,
    );
    if (rows.length === 0) return [];
    const lines = await loadInvoiceLines(
      this.#session,
      rows.map((row) => row.id),
    );
    return rows.map((row) => mapInvoice(row, lines.get(row.id) ?? []));
  }
}

function mapInvoice(row: InvoiceRow, lines: Invoice["lines"]): Invoice {
  if (row.status !== "draft") {
    throw BillingPostgresError.invalidStoredValue("invoices.status", "unsupported status");
  }
  const direction = decodeDirection(row.direction) as InvoiceDirection;
  return new Invoice({
    id: row.id,
    direction,
    status: row.status,
    revision: row.revision,
    counterparty: decodeParty(row.counterparty),
    currency: decodeCurrency(row.currency_code, row.currency_scale),
    pricesIncludeTaxes: row.prices_include_taxes,
    issuerSnapshot: decodeIssuerSnapshot(row.issuer_snapshot),
    seriesId: row.series_id,
    supplierVoucher: decodeSupplierVoucher(row.supplier_voucher),
    lines,
  });
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { readonly code?: unknown }).code;
  const name = (error as { readonly constraint?: unknown }).constraint;
  return code === "23505" && name === constraint;
}
