import { FiscalError } from "../../domain/index.js";
import type { RecordFiscalAuthorizationDto, RecordFiscalRejectionDto } from "./dto.js";
import { toFiscalOperationDto } from "./mappers.js";
import type {
  FiscalDocumentNumberStore,
  FiscalDocumentState,
  FiscalOperationReader,
  FiscalOperationWriter,
} from "./ports.js";

export type FiscalOperationDtoResult = ReturnType<typeof toFiscalOperationDto>;

export async function markRequesting(
  reader: FiscalOperationReader,
  writer: FiscalOperationWriter,
  rawDocumentId: string,
): Promise<FiscalOperationDtoResult> {
  const documentId = requireDocumentId(rawDocumentId);
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const current = await reader.findById(documentId);
    if (current === null) throw FiscalError.notFound(documentId);
    const next = current.markRequesting();
    if (next === current) return toFiscalOperationDto(current);
    const outcome = await writer.transition(documentId, current.status, next);
    if (outcome === "updated") return toFiscalOperationDto(next);
    if (outcome === "notFound") throw FiscalError.notFound(documentId);
  }
  throw FiscalError.invalidTransition(documentId, "pending", "requesting");
}

export async function recordAuthorization(
  reader: FiscalOperationReader,
  writer: FiscalOperationWriter,
  documents: FiscalDocumentNumberStore,
  rawDocumentId: string,
  dto: RecordFiscalAuthorizationDto,
): Promise<FiscalOperationDtoResult> {
  const documentId = requireDocumentId(rawDocumentId);
  const authorizationCode = requireAuthorizationCode(dto?.authorizationCode);
  if (!(dto?.authorizedAt instanceof Date) || Number.isNaN(dto.authorizedAt.getTime())) {
    throw FiscalError.invalidAuthorizedAt();
  }
  const authorizedAt = new Date(dto.authorizedAt.getTime());
  const requestedNumber = normalizeOptionalNumber(dto.number);

  for (let iteration = 0; iteration < 5; iteration += 1) {
    const current = await reader.findById(documentId);
    if (current === null) throw FiscalError.notFound(documentId);
    const document = await documents.read(documentId, current.documentKind);
    if (document === null) throw FiscalError.documentNotFound(documentId);
    const resolved = resolveFiscalNumber(document, requestedNumber);
    const decision = current.authorize({
      authorizationCode,
      authorizedAt,
      fiscalNumber: resolved.number,
      ...(dto.evidence === undefined ? {} : { evidence: dto.evidence }),
    });
    if (decision === current) return toFiscalOperationDto(current);
    const outcome = await writer.transition(documentId, "requesting", decision);
    if (outcome === "updated") {
      if (resolved.completeExternal) {
        const completion = await documents.completeExternalNumber(
          documentId,
          current.documentKind,
          resolved.number,
        );
        applyCompletion(completion, documentId, resolved.number);
      }
      return toFiscalOperationDto(decision);
    }
    if (outcome === "notFound") throw FiscalError.notFound(documentId);
  }
  throw FiscalError.invalidTransition(documentId, "requesting", "authorized");
}

export async function recordRejection(
  reader: FiscalOperationReader,
  writer: FiscalOperationWriter,
  rawDocumentId: string,
  dto: RecordFiscalRejectionDto,
): Promise<FiscalOperationDtoResult> {
  const documentId = requireDocumentId(rawDocumentId);
  if (typeof dto !== "object" || dto === null) {
    throw FiscalError.invalidRejectionReason();
  }
  const input = {
    reason: dto.reason,
    ...(dto.code === undefined ? {} : { code: dto.code }),
    ...(dto.evidence === undefined ? {} : { evidence: dto.evidence }),
  };
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const current = await reader.findById(documentId);
    if (current === null) throw FiscalError.notFound(documentId);
    const decision = current.reject(input);
    if (decision === current) return toFiscalOperationDto(current);
    const outcome = await writer.transition(documentId, "requesting", decision);
    if (outcome === "updated") return toFiscalOperationDto(decision);
    if (outcome === "notFound") throw FiscalError.notFound(documentId);
  }
  throw FiscalError.invalidTransition(documentId, "requesting", "rejected");
}

function resolveFiscalNumber(
  document: FiscalDocumentState,
  requestedNumber: number | null,
): { readonly number: number; readonly completeExternal: boolean } {
  if (document.numbering === "internal") {
    if (document.number === null) {
      throw FiscalError.numberingConflict(document.documentId, "internal document has no number");
    }
    if (requestedNumber !== null && requestedNumber !== document.number) {
      throw FiscalError.numberConflict(document.documentId, document.number, requestedNumber);
    }
    return { number: document.number, completeExternal: false };
  }
  if (document.numbering === "external") {
    if (requestedNumber === null) throw FiscalError.numberRequired(document.documentId);
    if (document.number !== null && document.number !== requestedNumber) {
      throw FiscalError.numberingConflict(
        document.documentId,
        `external document already uses number ${String(document.number)}`,
      );
    }
    return { number: requestedNumber, completeExternal: document.number === null };
  }
  if (document.number !== null) {
    if (requestedNumber !== null && requestedNumber !== document.number) {
      throw FiscalError.numberConflict(document.documentId, document.number, requestedNumber);
    }
    return { number: document.number, completeExternal: false };
  }
  if (requestedNumber === null) throw FiscalError.numberRequired(document.documentId);
  return { number: requestedNumber, completeExternal: false };
}

function applyCompletion(
  completion: "completed" | "notFound" | "alreadyNumbered" | "notExternal" | "duplicateNumber",
  documentId: string,
  number: number,
): void {
  if (completion === "completed") return;
  if (completion === "duplicateNumber") throw FiscalError.duplicateNumber(documentId, number);
  if (completion === "notFound") throw FiscalError.documentNotFound(documentId);
  if (completion === "notExternal") {
    throw FiscalError.numberingConflict(
      documentId,
      "document series does not use external numbering",
    );
  }
  throw FiscalError.numberingConflict(documentId, "external number was already completed");
}

export function requireDocumentId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw FiscalError.invalidDocumentId();
  }
  return value.trim();
}

function requireAuthorizationCode(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw FiscalError.invalidAuthorizationCode();
  }
  return value.trim();
}

export function normalizeOptionalNumber(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 999_999_999) {
    throw FiscalError.invalidFiscalNumber();
  }
  return value;
}
