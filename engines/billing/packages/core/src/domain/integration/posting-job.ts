import { Currency, ExchangeRate } from "@pazos-dev/money";

import { isIsoDate } from "../shared/rules/iso-date.js";
import { IntegrationError } from "./errors.js";
import { PostingJobLine } from "./posting-job-line.js";

export const POSTING_DOCUMENT_KINDS = [
  "sale-invoice",
  "purchase-invoice",
  "sale-credit-note",
  "sale-debit-note",
  "purchase-credit-note",
  "purchase-debit-note",
] as const;

export type PostingDocumentKind = (typeof POSTING_DOCUMENT_KINDS)[number];
export type PostingJobStatus = "pending" | "posted" | "failed";

/** Identidad estable del hecho contable: el tipo de documento evita colisiones entre facturas y notas. */
export function postingFactId(documentKind: PostingDocumentKind, documentId: string): string {
  if (typeof documentKind !== "string" || !POSTING_DOCUMENT_KINDS.includes(documentKind)) {
    throw IntegrationError.invalidDocumentKind(documentKind);
  }
  const id = requireText(documentId, IntegrationError.invalidDocumentId);
  return `${documentKind}:${id}`;
}

export interface PostingJobProps {
  readonly factId: string;
  readonly documentId: string;
  readonly documentKind: PostingDocumentKind;
  readonly status?: PostingJobStatus | undefined;
  readonly attempts?: number | undefined;
  readonly lastError?: string | null | undefined;
  readonly entryId?: string | null | undefined;
  readonly accountingDate: string;
  readonly currency: Currency;
  readonly rates?: readonly ExchangeRate[] | undefined;
  readonly description: string;
  readonly lines: readonly PostingJobLine[];
}

/** Trabajo contable durable e inmutable por hecho economico con snapshot congelado. */
export class PostingJob {
  readonly factId: string;
  readonly documentId: string;
  readonly documentKind: PostingDocumentKind;
  readonly status: PostingJobStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly entryId: string | null;
  readonly accountingDate: string;
  readonly currency: Currency;
  readonly rates: readonly ExchangeRate[];
  readonly description: string;
  readonly lines: readonly PostingJobLine[];

  constructor(props: PostingJobProps) {
    if (typeof props !== "object" || props === null) {
      throw IntegrationError.invalidJob("expected an object");
    }
    if (
      typeof props.documentKind !== "string" ||
      !POSTING_DOCUMENT_KINDS.includes(props.documentKind)
    ) {
      throw IntegrationError.invalidDocumentKind(props.documentKind);
    }
    this.documentKind = props.documentKind;
    this.documentId = requireText(props.documentId, IntegrationError.invalidDocumentId);
    const expectedFactId = postingFactId(this.documentKind, this.documentId);
    const factId = requireText(props.factId, IntegrationError.invalidFactId);
    if (factId !== expectedFactId) {
      throw IntegrationError.invalidFactIdentity(factId, expectedFactId);
    }
    this.factId = factId;
    const status = props.status ?? "pending";
    if (status !== "pending" && status !== "posted" && status !== "failed") {
      throw IntegrationError.invalidStatus(status);
    }
    this.status = status;
    const attempts = props.attempts ?? 0;
    if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 0) {
      throw IntegrationError.invalidJob("attempts must be a non-negative integer");
    }
    this.attempts = attempts;
    this.lastError = normalizeOptionalText(props.lastError, "lastError");
    this.entryId = normalizeOptionalText(props.entryId, "entryId");
    if (this.status === "posted" && this.entryId === null) {
      throw IntegrationError.invalidJob("a posted job requires its entryId");
    }
    if (this.status !== "posted" && this.entryId !== null) {
      throw IntegrationError.invalidJob("only a posted job can store its entryId");
    }
    if (this.status === "failed" && this.lastError === null) {
      throw IntegrationError.invalidJob("a failed job requires its lastError");
    }
    if (!isIsoDate(props.accountingDate)) {
      throw IntegrationError.invalidAccountingDate();
    }
    this.accountingDate = props.accountingDate;
    if (!(props.currency instanceof Currency)) {
      throw IntegrationError.invalidCurrency();
    }
    this.currency = props.currency;
    this.rates = normalizeRates(props.rates ?? []);
    if (typeof props.description !== "string" || props.description.trim() === "") {
      throw IntegrationError.invalidDescription();
    }
    this.description = props.description.trim();
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw IntegrationError.invalidJob("a posting job needs at least one line");
    }
    let debit = 0n;
    let credit = 0n;
    for (const line of props.lines) {
      if (!(line instanceof PostingJobLine)) {
        throw IntegrationError.invalidLine("each line must be a PostingJobLine");
      }
      if (!line.amount.currency.equals(this.currency)) {
        throw IntegrationError.invalidLine("every line must use the posting currency");
      }
      if (line.side === "debit") debit += line.amount.minorUnits;
      else credit += line.amount.minorUnits;
    }
    if (debit !== credit) {
      throw IntegrationError.unbalanced(this.currency.code, debit, credit);
    }
    this.lines = Object.freeze([...props.lines]);
    Object.freeze(this);
  }

  post(rawEntryId: string): PostingJob {
    const entryId = requireText(rawEntryId, IntegrationError.invalidEntryId);
    if (this.status === "posted") {
      if (this.entryId === entryId) return this;
      throw IntegrationError.entryConflict(this.factId, this.entryId ?? "", entryId);
    }
    if (this.status !== "pending") {
      throw IntegrationError.invalidTransition(this.factId, this.status, "posted");
    }
    return new PostingJob({
      ...this.props(),
      status: "posted",
      entryId,
      lastError: null,
    });
  }

  fail(rawError: string): PostingJob {
    if (typeof rawError !== "string" || rawError.trim() === "") {
      throw IntegrationError.invalidFailure("error must be a non-empty string");
    }
    if (this.status !== "pending") {
      throw IntegrationError.invalidTransition(this.factId, this.status, "failed");
    }
    return new PostingJob({
      ...this.props(),
      status: "failed",
      attempts: this.attempts + 1,
      lastError: rawError.trim(),
      entryId: null,
    });
  }

  retry(): PostingJob {
    if (this.status !== "failed") {
      throw IntegrationError.invalidTransition(this.factId, this.status, "pending");
    }
    return new PostingJob({
      ...this.props(),
      status: "pending",
      entryId: null,
    });
  }

  private props(): PostingJobProps {
    return {
      factId: this.factId,
      documentId: this.documentId,
      documentKind: this.documentKind,
      status: this.status,
      attempts: this.attempts,
      lastError: this.lastError,
      entryId: this.entryId,
      accountingDate: this.accountingDate,
      currency: this.currency,
      rates: this.rates,
      description: this.description,
      lines: this.lines,
    };
  }
}

function requireText(value: unknown, create: () => IntegrationError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}

function normalizeOptionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw IntegrationError.invalidJob(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

function normalizeRates(value: unknown): readonly ExchangeRate[] {
  if (!Array.isArray(value)) {
    throw IntegrationError.invalidJob("rates must be an array");
  }
  const seen = new Set<string>();
  const result = value.map((rate) => {
    if (!(rate instanceof ExchangeRate)) {
      throw IntegrationError.invalidJob("each rate must be an ExchangeRate");
    }
    const key = JSON.stringify(rate.toJSON());
    if (seen.has(key)) {
      throw IntegrationError.invalidJob("duplicate exchange rate in posting snapshot");
    }
    seen.add(key);
    return rate;
  });
  return Object.freeze(result);
}
