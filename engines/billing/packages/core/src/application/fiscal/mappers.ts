import type { FiscalEvidence, FiscalOperation, FiscalSetting } from "../../domain/index.js";
import type { FiscalDocumentKind, FiscalOperationStatus } from "../../domain/index.js";
import type { FiscalSettingDto, FiscalOperationDto } from "./dto.js";

export function toFiscalOperationDto(operation: FiscalOperation): FiscalOperationDto {
  return Object.freeze({
    operationId: operation.operationId,
    documentId: operation.documentId,
    documentKind: operation.documentKind,
    status: operation.status,
    attempts: operation.attempts,
    lastError: operation.lastError,
    authorizationCode: operation.authorizationCode,
    authorizedAt:
      operation.authorizedAt === null ? null : new Date(operation.authorizedAt.getTime()),
    fiscalNumber: operation.fiscalNumber,
    rejectionCode: operation.rejectionCode,
    evidence: operation.evidence,
  });
}

export function toFiscalSettingDto(setting: FiscalSetting): FiscalSettingDto {
  return Object.freeze({
    documentKind: setting.documentKind,
    fiscalRequired: setting.fiscalRequired,
  });
}

export function defaultFiscalSettingDto(documentKind: FiscalDocumentKind): FiscalSettingDto {
  return Object.freeze({ documentKind, fiscalRequired: false });
}

export type { FiscalEvidence, FiscalOperationStatus };
