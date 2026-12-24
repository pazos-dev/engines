import {
  FiscalOperation,
  type FiscalDocumentKind,
  type FiscalEvidence,
  type FiscalOperationFilter,
  type FiscalOperationInsertion,
  type FiscalOperationReader,
  type FiscalOperationStatus,
  type FiscalOperationTransition,
  type FiscalOperationWriter,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface FiscalOperationRow {
  readonly operation_id: string;
  readonly document_id: string;
  readonly document_kind: string;
  readonly status: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly authorization_code: string | null;
  readonly authorized_at: Date | string | null;
  readonly fiscal_number: number | null;
  readonly rejection_code: string | null;
  readonly evidence: unknown;
}

const OPERATION_COLUMNS = `operation_id, document_id, document_kind, status, attempts,
  last_error, authorization_code, authorized_at, fiscal_number, rejection_code, evidence`;

/** Repositorio Postgres de FiscalOperation con RLS y transiciones condicionales. */
export class PgFiscalStore implements FiscalOperationReader, FiscalOperationWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(operation: FiscalOperation): Promise<FiscalOperationInsertion> {
    const scope = this.#session.requireScope();
    try {
      await this.#session.query(
        `insert into billing.fiscal_operations
           (company_id, operation_id, document_id, document_kind, status, attempts, last_error,
            authorization_code, authorized_at, fiscal_number, rejection_code, evidence)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
        [
          scope.companyId,
          operation.operationId,
          operation.documentId,
          operation.documentKind,
          operation.status,
          operation.attempts,
          operation.lastError,
          operation.authorizationCode,
          operation.authorizedAt,
          operation.fiscalNumber,
          operation.rejectionCode,
          operation.evidence === null ? null : JSON.stringify(operation.evidence),
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, "fiscal_operations_pkey")) return { status: "idTaken" };
      if (isUniqueViolation(error, "fiscal_operations_document_unique")) {
        return { status: "idTaken" };
      }
      throw error;
    }
    return { status: "inserted" };
  }

  async transition(
    operationId: string,
    expectedStatus: FiscalOperationStatus,
    operation: FiscalOperation,
  ): Promise<FiscalOperationTransition> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query(
      `update billing.fiscal_operations
          set status = $4,
              attempts = $5,
              last_error = $6,
              authorization_code = $7,
              authorized_at = $8,
              fiscal_number = $9,
              rejection_code = $10,
              evidence = $11::jsonb,
              updated_at = now()
        where company_id = $1 and operation_id = $2 and status = $3`,
      [
        scope.companyId,
        operationId,
        expectedStatus,
        operation.status,
        operation.attempts,
        operation.lastError,
        operation.authorizationCode,
        operation.authorizedAt,
        operation.fiscalNumber,
        operation.rejectionCode,
        operation.evidence === null ? null : JSON.stringify(operation.evidence),
      ],
    );
    if ((updated.rowCount ?? 0) === 1) return "updated";
    const existing = await this.#session.query<{ readonly status: string }>(
      `select status from billing.fiscal_operations
        where company_id = $1 and operation_id = $2`,
      [scope.companyId, operationId],
    );
    if (existing.rows[0] === undefined) return "notFound";
    return "statusConflict";
  }

  async findById(documentId: string): Promise<FiscalOperation | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<FiscalOperationRow>(
      `select ${OPERATION_COLUMNS} from billing.fiscal_operations where operation_id = $1`,
      [documentId],
    );
    const row = rows[0];
    return row === undefined ? null : mapOperation(row);
  }

  async list(
    filter: FiscalOperationFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly FiscalOperation[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`operation_id > $${String(values.length)}`);
    }
    if (filter.status !== undefined) {
      values.push(filter.status);
      conditions.push(`status = $${String(values.length)}`);
    }
    if (filter.documentKind !== undefined) {
      values.push(filter.documentKind);
      conditions.push(`document_kind = $${String(values.length)}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<FiscalOperationRow>(
      `select ${OPERATION_COLUMNS}
         from billing.fiscal_operations
         ${where}
        order by operation_id asc
        limit $${String(values.length)}`,
      values,
    );
    return rows.map(mapOperation);
  }
}

function mapOperation(row: FiscalOperationRow): FiscalOperation {
  return new FiscalOperation({
    operationId: row.operation_id,
    documentId: row.document_id,
    documentKind: decodeDocumentKind(row.document_kind),
    status: decodeStatus(row.status),
    attempts: row.attempts,
    lastError: row.last_error,
    authorizationCode: row.authorization_code,
    authorizedAt: decodeDate(row.authorized_at),
    fiscalNumber: row.fiscal_number,
    rejectionCode: row.rejection_code,
    evidence: decodeEvidence(row.evidence),
  });
}

function decodeDocumentKind(value: string): FiscalDocumentKind {
  const kinds: readonly FiscalDocumentKind[] = [
    "sale-invoice",
    "purchase-invoice",
    "sale-credit-note",
    "sale-debit-note",
    "purchase-credit-note",
    "purchase-debit-note",
  ];
  if (!kinds.includes(value as FiscalDocumentKind)) {
    throw BillingPostgresError.invalidStoredValue("fiscal_operations.document_kind", value);
  }
  return value as FiscalDocumentKind;
}

function decodeStatus(value: string): FiscalOperationStatus {
  const statuses: readonly FiscalOperationStatus[] = [
    "not-required",
    "pending",
    "requesting",
    "authorized",
    "rejected",
  ];
  if (!statuses.includes(value as FiscalOperationStatus)) {
    throw BillingPostgresError.invalidStoredValue("fiscal_operations.status", value);
  }
  return value as FiscalOperationStatus;
}

function decodeDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return new Date(value.getTime());
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw BillingPostgresError.invalidStoredValue("fiscal_operations.authorized_at", "invalid date");
}

function decodeEvidence(value: unknown): FiscalEvidence | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue("fiscal_operations.evidence", "expected object");
  }
  return value as FiscalEvidence;
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { readonly code?: unknown }).code;
  const name = (error as { readonly constraint?: unknown }).constraint;
  return code === "23505" && name === constraint;
}
