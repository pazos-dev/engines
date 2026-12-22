import {
  FiscalError,
  FiscalOperation,
  type FiscalEvidence,
  type Invoice,
  type Note,
} from "../../domain/index.js";
import type { RecordFiscalAuthorizationDto, RecordFiscalRejectionDto } from "./dto.js";
import { toFiscalOperationDto } from "./mappers.js";
import type { FiscalIssueRequest, FiscalIssueResult, FiscalWorkerContext } from "./ports.js";
import {
  buildFiscalIssueRequestFromInvoice,
  buildFiscalIssueRequestFromNote,
  fiscalDocumentKindOfNote,
} from "./request.js";
import {
  normalizeOptionalNumber,
  recordAuthorization,
  recordRejection,
  requireDocumentId,
  type FiscalOperationDtoResult,
} from "./transition-helpers.js";

/** Protocolo del worker: consulta primero, reintenta con el mismo operationId y concilia. */
export async function processFiscalOperation(
  context: FiscalWorkerContext,
  rawDocumentId: string,
): Promise<FiscalOperationDtoResult> {
  const documentId = requireDocumentId(rawDocumentId);
  let current = await context.reader.findById(documentId);
  if (current === null) throw FiscalError.notFound(documentId);
  if (isTerminal(current)) return toFiscalOperationDto(current);
  if (current.status === "pending") {
    current = operationFromDto(await markRequestingForWorker(context, documentId));
    if (isTerminal(current)) return toFiscalOperationDto(current);
  }
  if (current.status !== "requesting") {
    throw FiscalError.invalidTransition(documentId, current.status, "requesting");
  }

  const queried = normalizePortResult(await context.port.query(documentId));
  if (queried.status === "authorized") {
    return recordAuthorization(
      context.reader,
      context.writer,
      context.documents,
      documentId,
      authorizationDto(queried),
    );
  }
  if (queried.status === "rejected") {
    return recordRejection(context.reader, context.writer, documentId, rejectionDto(queried));
  }

  const attempted = await beginAttempt(context, documentId);
  if (isTerminal(attempted)) return toFiscalOperationDto(attempted);
  const request = await buildRequest(context, attempted);
  const result = normalizePortResult(await context.port.requestIssue(request));
  if (result.status === "authorized") {
    return recordAuthorization(
      context.reader,
      context.writer,
      context.documents,
      documentId,
      authorizationDto(result),
    );
  }
  if (result.status === "rejected") {
    return recordRejection(context.reader, context.writer, documentId, rejectionDto(result));
  }
  const pending = await recordPending(context, documentId);
  return toFiscalOperationDto(pending);
}

async function markRequestingForWorker(
  context: FiscalWorkerContext,
  documentId: string,
): Promise<FiscalOperationDtoResult> {
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const current = await context.reader.findById(documentId);
    if (current === null) throw FiscalError.notFound(documentId);
    const next = current.markRequesting();
    if (next === current) return toFiscalOperationDto(current);
    const outcome = await context.writer.transition(documentId, current.status, next);
    if (outcome === "updated") return toFiscalOperationDto(next);
    if (outcome === "notFound") throw FiscalError.notFound(documentId);
  }
  throw FiscalError.invalidTransition(documentId, "pending", "requesting");
}

async function beginAttempt(
  context: FiscalWorkerContext,
  documentId: string,
): Promise<FiscalOperation> {
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const current = await context.reader.findById(documentId);
    if (current === null) throw FiscalError.notFound(documentId);
    if (current.status !== "requesting") return current;
    const next = current.beginAttempt();
    const outcome = await context.writer.transition(documentId, "requesting", next);
    if (outcome === "updated") return next;
    if (outcome === "notFound") throw FiscalError.notFound(documentId);
  }
  throw FiscalError.invalidTransition(documentId, "requesting", "requesting");
}

async function recordPending(
  context: FiscalWorkerContext,
  documentId: string,
): Promise<FiscalOperation> {
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const current = await context.reader.findById(documentId);
    if (current === null) throw FiscalError.notFound(documentId);
    if (current.status !== "requesting") return current;
    const next = current.recordPending();
    const outcome = await context.writer.transition(documentId, "requesting", next);
    if (outcome === "updated") return next;
    if (outcome === "notFound") throw FiscalError.notFound(documentId);
  }
  throw FiscalError.invalidTransition(documentId, "requesting", "requesting");
}

async function buildRequest(
  context: FiscalWorkerContext,
  operation: FiscalOperation,
): Promise<FiscalIssueRequest> {
  const document = await context.documents.read(operation.documentId, operation.documentKind);
  if (document === null) throw FiscalError.documentNotFound(operation.documentId);
  const series = {
    seriesId: document.seriesId,
    seriesCode: document.seriesCode,
    numbering: document.numbering,
  };
  if (operation.documentKind === "sale-invoice" || operation.documentKind === "purchase-invoice") {
    const invoice: Invoice | null = await context.invoices.findById(operation.documentId);
    if (invoice === null) throw FiscalError.documentNotFound(operation.documentId);
    return buildFiscalIssueRequestFromInvoice(invoice, series);
  }
  const note: Note | null = await context.notes.findById(operation.documentId);
  if (note === null) throw FiscalError.documentNotFound(operation.documentId);
  if (fiscalDocumentKindOfNote(note) !== operation.documentKind) {
    throw FiscalError.invalidOperation(`note ${note.id} does not match ${operation.documentKind}`);
  }
  return buildFiscalIssueRequestFromNote(note, series);
}

function normalizePortResult(value: unknown): FiscalIssueResult {
  if (typeof value !== "object" || value === null || !("status" in value)) {
    throw FiscalError.invalidPortResult("expected an object with status");
  }
  const status = (value as { readonly status?: unknown }).status;
  if (status === "pending") return Object.freeze({ status: "pending" });
  if (status === "authorized") {
    const candidate = value as {
      readonly authorizationCode?: unknown;
      readonly authorizedAt?: unknown;
      readonly number?: unknown;
      readonly evidence?: unknown;
    };
    if (
      typeof candidate.authorizationCode !== "string" ||
      candidate.authorizationCode.trim() === "" ||
      !(candidate.authorizedAt instanceof Date) ||
      Number.isNaN(candidate.authorizedAt.getTime())
    ) {
      throw FiscalError.invalidPortResult("authorized result needs code and authorizedAt");
    }
    const number =
      candidate.number === undefined ? undefined : normalizeOptionalNumber(candidate.number);
    return Object.freeze({
      status: "authorized",
      authorizationCode: candidate.authorizationCode,
      authorizedAt: new Date(candidate.authorizedAt.getTime()),
      ...(number === null || number === undefined ? {} : { number }),
      ...(candidate.evidence === undefined || candidate.evidence === null
        ? {}
        : { evidence: requireEvidence(candidate.evidence) }),
    });
  }
  if (status === "rejected") {
    const candidate = value as {
      readonly reason?: unknown;
      readonly code?: unknown;
      readonly evidence?: unknown;
    };
    if (typeof candidate.reason !== "string" || candidate.reason.trim() === "") {
      throw FiscalError.invalidPortResult("rejected result needs a reason");
    }
    if (candidate.code !== undefined && typeof candidate.code !== "string") {
      throw FiscalError.invalidPortResult("rejected code must be a string when present");
    }
    return Object.freeze({
      status: "rejected",
      reason: candidate.reason,
      ...(typeof candidate.code === "string" ? { code: candidate.code } : {}),
      ...(candidate.evidence === undefined || candidate.evidence === null
        ? {}
        : { evidence: requireEvidence(candidate.evidence) }),
    });
  }
  throw FiscalError.invalidPortResult(`unsupported status ${String(status)}`);
}

function requireEvidence(value: unknown): FiscalEvidence {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw FiscalError.invalidPortResult("evidence must be a JSON object");
  }
  return value as FiscalEvidence;
}

function authorizationDto(
  result: Extract<FiscalIssueResult, { readonly status: "authorized" }>,
): RecordFiscalAuthorizationDto {
  return {
    authorizationCode: result.authorizationCode,
    authorizedAt: result.authorizedAt,
    ...(result.number === undefined ? {} : { number: result.number }),
    ...(result.evidence === undefined ? {} : { evidence: result.evidence }),
  };
}

function rejectionDto(
  result: Extract<FiscalIssueResult, { readonly status: "rejected" }>,
): RecordFiscalRejectionDto {
  return {
    reason: result.reason,
    ...(result.code === undefined ? {} : { code: result.code }),
    ...(result.evidence === undefined ? {} : { evidence: result.evidence }),
  };
}

function operationFromDto(dto: FiscalOperationDtoResult): FiscalOperation {
  return new FiscalOperation({
    operationId: dto.operationId,
    documentId: dto.documentId,
    documentKind: dto.documentKind,
    status: dto.status,
    attempts: dto.attempts,
    lastError: dto.lastError,
    authorizationCode: dto.authorizationCode,
    authorizedAt: dto.authorizedAt,
    fiscalNumber: dto.fiscalNumber,
    rejectionCode: dto.rejectionCode,
    evidence: dto.evidence,
  });
}

function isTerminal(operation: FiscalOperation): boolean {
  return (
    operation.status === "not-required" ||
    operation.status === "authorized" ||
    operation.status === "rejected"
  );
}
