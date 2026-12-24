import type {
  FiscalDocumentKind,
  FiscalDocumentNumberStore,
  FiscalDocumentState,
  FiscalNumberCompletion,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface DocumentRow {
  readonly id: string;
  readonly series_id: string | null;
  readonly series_code: string | null;
  readonly numbering: string | null;
  readonly number: number | null;
}

/** Lectura y completado controlado del numero de facturas/notas en series externas. */
export class PgFiscalDocumentStore implements FiscalDocumentNumberStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async read(
    documentId: string,
    documentKind: FiscalDocumentKind,
  ): Promise<FiscalDocumentState | null> {
    this.#session.requireScope();
    const table = isInvoiceKind(documentKind) ? "billing.invoices" : "billing.notes";
    const { rows } = await this.#session.query<DocumentRow>(
      `select d.id, d.series_id, s.series_code, s.numbering, d.number
         from ${table} d
         left join billing.document_series s
           on s.company_id = d.company_id and s.id = d.series_id
        where d.id = $1`,
      [documentId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return Object.freeze({
      documentId: row.id,
      documentKind,
      seriesId: row.series_id,
      seriesCode: row.series_code,
      numbering: decodeNumbering(row.numbering),
      number: row.number,
    });
  }

  async completeExternalNumber(
    documentId: string,
    documentKind: FiscalDocumentKind,
    number: number,
  ): Promise<FiscalNumberCompletion> {
    this.#session.requireScope();
    const invoice = isInvoiceKind(documentKind);
    const table = invoice ? "billing.invoices" : "billing.notes";
    const uniqueConstraint = invoice
      ? "invoices_series_number_unique"
      : "notes_series_number_unique";
    try {
      const updated = await this.#session.query(
        invoice
          ? `update billing.invoices
                set number = $2, updated_at = now()
              where id = $1 and number is null
                and series_id is not null`
          : `update billing.notes
                set number = $2
              where id = $1 and number is null
                and series_id is not null`,
        [documentId, number],
      );
      if ((updated.rowCount ?? 0) === 1) return "completed";
    } catch (error) {
      if (isConstraintViolation(error, "23505", uniqueConstraint)) return "duplicateNumber";
      if (isSqlState(error, "23514")) return "notExternal";
      throw error;
    }
    const existing = await this.#session.query<{ readonly number: number | null }>(
      `select number from ${table} where id = $1`,
      [documentId],
    );
    const row = existing.rows[0];
    if (row === undefined) return "notFound";
    if (row.number !== null) return "alreadyNumbered";
    return "notExternal";
  }
}

function isInvoiceKind(kind: FiscalDocumentKind): boolean {
  return kind === "sale-invoice" || kind === "purchase-invoice";
}

function decodeNumbering(value: string | null): "internal" | "external" | null {
  if (value === null) return null;
  if (value === "internal" || value === "external") return value;
  throw BillingPostgresError.invalidStoredValue("document_series.numbering", value);
}

function isConstraintViolation(error: unknown, code: string, constraint: string): boolean {
  return isSqlState(error, code) && constraintName(error) === constraint;
}

function isSqlState(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === code
  );
}

function constraintName(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const constraint = (error as { readonly constraint?: unknown }).constraint;
  return typeof constraint === "string" ? constraint : undefined;
}
