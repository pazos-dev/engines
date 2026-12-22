import { evidenceEquals, normalizeEvidence } from "./evidence.js";
import type { FiscalEvidence } from "./evidence.js";
import { FiscalError } from "./errors.js";

export const FISCAL_DOCUMENT_KINDS = [
  "sale-invoice",
  "sale-credit-note",
  "sale-debit-note",
  "purchase-invoice",
  "purchase-credit-note",
  "purchase-debit-note",
] as const;

export type FiscalDocumentKind = (typeof FISCAL_DOCUMENT_KINDS)[number];

export const FISCAL_OPERATION_STATUSES = [
  "not-required",
  "pending",
  "requesting",
  "authorized",
  "rejected",
] as const;

export type FiscalOperationStatus = (typeof FISCAL_OPERATION_STATUSES)[number];

export interface FiscalOperationProps {
  readonly operationId: string;
  readonly documentId: string;
  readonly documentKind: FiscalDocumentKind;
  readonly status?: FiscalOperationStatus | undefined;
  readonly attempts?: number | undefined;
  readonly lastError?: string | null | undefined;
  readonly authorizationCode?: string | null | undefined;
  readonly authorizedAt?: Date | null | undefined;
  readonly fiscalNumber?: number | null | undefined;
  readonly rejectionCode?: string | null | undefined;
  readonly evidence?: FiscalEvidence | null | undefined;
}

export interface FiscalAuthorizationInput {
  readonly authorizationCode: string;
  readonly authorizedAt: Date;
  readonly fiscalNumber: number;
  readonly evidence?: FiscalEvidence | null | undefined;
}

export interface FiscalRejectionInput {
  readonly reason: string;
  readonly code?: string | null | undefined;
  readonly evidence?: FiscalEvidence | null | undefined;
}

/** Registro fiscal independiente de un comprobante, con evidencia y resultado inmutable. */
export class FiscalOperation {
  readonly operationId: string;
  readonly documentId: string;
  readonly documentKind: FiscalDocumentKind;
  readonly status: FiscalOperationStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly authorizationCode: string | null;
  readonly authorizedAt: Date | null;
  readonly fiscalNumber: number | null;
  readonly rejectionCode: string | null;
  readonly evidence: FiscalEvidence | null;

  constructor(props: FiscalOperationProps) {
    if (typeof props !== "object" || props === null) {
      throw FiscalError.invalidOperationId();
    }
    const operationId = requireText(props.operationId, FiscalError.invalidOperationId);
    const documentId = requireText(props.documentId, FiscalError.invalidDocumentId);
    if (operationId !== documentId) {
      throw FiscalError.invalidOperationId("operationId must equal documentId");
    }
    this.operationId = operationId;
    this.documentId = documentId;
    if (!FISCAL_DOCUMENT_KINDS.includes(props.documentKind)) {
      throw FiscalError.invalidDocumentKind(props.documentKind);
    }
    this.documentKind = props.documentKind;
    const status = props.status ?? "not-required";
    if (!FISCAL_OPERATION_STATUSES.includes(status)) {
      throw FiscalError.invalidStatus(status);
    }
    this.status = status;
    const attempts = props.attempts ?? 0;
    if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 0) {
      throw FiscalError.invalidAttempts();
    }
    this.attempts = attempts;
    this.lastError = optionalText(props.lastError, FiscalError.invalidOperation);
    this.authorizationCode = optionalText(
      props.authorizationCode,
      FiscalError.invalidAuthorizationCode,
    );
    this.authorizedAt = normalizeDate(props.authorizedAt);
    this.fiscalNumber = normalizeNumber(props.fiscalNumber);
    this.rejectionCode = optionalText(props.rejectionCode, FiscalError.invalidRejectionCode);
    this.evidence = normalizeEvidence(props.evidence);
    assertState(this);
    Object.freeze(this);
  }

  markRequesting(): FiscalOperation {
    if (this.status === "requesting") return this;
    if (this.status !== "pending") {
      throw FiscalError.invalidTransition(this.operationId, this.status, "requesting");
    }
    return this.next({ status: "requesting", lastError: null });
  }

  beginAttempt(): FiscalOperation {
    if (this.status !== "requesting") {
      throw FiscalError.invalidTransition(this.operationId, this.status, "requesting");
    }
    return this.next({ attempts: this.attempts + 1, lastError: null });
  }

  recordPending(rawError?: string): FiscalOperation {
    if (this.status !== "requesting") {
      throw FiscalError.invalidTransition(this.operationId, this.status, "requesting");
    }
    const lastError =
      rawError === undefined
        ? "fiscal authorization pending"
        : requireText(rawError, FiscalError.invalidOperation);
    return this.next({ lastError });
  }

  authorize(input: FiscalAuthorizationInput): FiscalOperation {
    if (typeof input !== "object" || input === null) {
      throw FiscalError.invalidAuthorizationCode();
    }
    const authorizationCode = requireText(
      input.authorizationCode,
      FiscalError.invalidAuthorizationCode,
    );
    if (!(input.authorizedAt instanceof Date) || Number.isNaN(input.authorizedAt.getTime())) {
      throw FiscalError.invalidAuthorizedAt();
    }
    const authorizedAt = new Date(input.authorizedAt.getTime());
    const fiscalNumber = requireNumber(input.fiscalNumber);
    const evidence = normalizeEvidence(input.evidence);
    if (this.status === "authorized") {
      if (
        this.authorizationCode === authorizationCode &&
        this.authorizedAt !== null &&
        this.authorizedAt.getTime() === authorizedAt.getTime() &&
        this.fiscalNumber === fiscalNumber &&
        evidenceEquals(this.evidence, evidence)
      ) {
        return this;
      }
      throw FiscalError.resultConflict(this.operationId, "authorized");
    }
    if (this.status === "rejected") {
      throw FiscalError.resultConflict(this.operationId, "authorized");
    }
    if (this.status !== "requesting") {
      throw FiscalError.invalidTransition(this.operationId, this.status, "authorized");
    }
    return this.next({
      status: "authorized",
      authorizationCode,
      authorizedAt,
      fiscalNumber,
      lastError: null,
      rejectionCode: null,
      evidence,
    });
  }

  reject(input: FiscalRejectionInput): FiscalOperation {
    if (typeof input !== "object" || input === null) {
      throw FiscalError.invalidRejectionReason();
    }
    const reason = requireText(input.reason, FiscalError.invalidRejectionReason);
    const code = optionalText(input.code, FiscalError.invalidRejectionCode);
    const evidence = normalizeEvidence(input.evidence);
    if (this.status === "rejected") {
      if (
        this.lastError === reason &&
        this.rejectionCode === code &&
        evidenceEquals(this.evidence, evidence)
      ) {
        return this;
      }
      throw FiscalError.resultConflict(this.operationId, "rejected");
    }
    if (this.status === "authorized") {
      throw FiscalError.resultConflict(this.operationId, "rejected");
    }
    if (this.status !== "requesting") {
      throw FiscalError.invalidTransition(this.operationId, this.status, "rejected");
    }
    return this.next({
      status: "rejected",
      lastError: reason,
      rejectionCode: code,
      authorizationCode: null,
      authorizedAt: null,
      fiscalNumber: null,
      evidence,
    });
  }

  private next(overrides: Partial<FiscalOperationProps>): FiscalOperation {
    return new FiscalOperation({
      operationId: this.operationId,
      documentId: this.documentId,
      documentKind: this.documentKind,
      status: this.status,
      attempts: this.attempts,
      lastError: this.lastError,
      authorizationCode: this.authorizationCode,
      authorizedAt: this.authorizedAt,
      fiscalNumber: this.fiscalNumber,
      rejectionCode: this.rejectionCode,
      evidence: this.evidence,
      ...overrides,
    });
  }
}

function assertState(operation: FiscalOperation): void {
  const noResult =
    operation.authorizationCode === null &&
    operation.authorizedAt === null &&
    operation.fiscalNumber === null &&
    operation.rejectionCode === null;
  if (operation.status === "not-required" || operation.status === "pending") {
    if (
      !noResult ||
      operation.attempts !== 0 ||
      operation.lastError !== null ||
      operation.evidence !== null
    ) {
      throw FiscalError.invalidOperation(`${operation.status} operation must be empty`);
    }
    return;
  }
  if (operation.status === "requesting") {
    if (!noResult || operation.evidence !== null) {
      throw FiscalError.invalidOperation("requesting operation cannot store a result");
    }
    return;
  }
  if (operation.status === "authorized") {
    if (
      operation.authorizationCode === null ||
      operation.authorizedAt === null ||
      operation.fiscalNumber === null ||
      operation.lastError !== null ||
      operation.rejectionCode !== null
    ) {
      throw FiscalError.invalidOperation("authorized operation requires code, date and number");
    }
    return;
  }
  if (
    operation.lastError === null ||
    operation.authorizationCode !== null ||
    operation.authorizedAt !== null ||
    operation.fiscalNumber !== null
  ) {
    throw FiscalError.invalidOperation("rejected operation requires only its reason and code");
  }
}

function requireText(value: unknown, create: (detail: string) => FiscalError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create("value must be a non-empty string");
  }
  return value.trim();
}

function optionalText(value: unknown, create: (detail: string) => FiscalError): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw create("value must be a non-empty string when present");
  }
  return value.trim();
}

function normalizeDate(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw FiscalError.invalidAuthorizedAt();
  }
  return new Date(value.getTime());
}

function normalizeNumber(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  return requireNumber(value);
}

function requireNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 999_999_999) {
    throw FiscalError.invalidFiscalNumber();
  }
  return value;
}
