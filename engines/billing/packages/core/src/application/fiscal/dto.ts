import type { FiscalEvidence } from "../../domain/index.js";
import type { FiscalDocumentKind, FiscalOperationStatus } from "../../domain/index.js";

export interface FiscalSettingDto {
  readonly documentKind: FiscalDocumentKind;
  readonly fiscalRequired: boolean;
}

export interface SetFiscalSettingDto {
  readonly documentKind: FiscalDocumentKind;
  readonly fiscalRequired: boolean;
}

export interface FiscalOperationDto {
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
}

export type FiscalStatusDto = FiscalOperationDto;

export interface RecordFiscalAuthorizationDto {
  readonly authorizationCode: string;
  readonly authorizedAt: Date;
  readonly number?: number | undefined;
  readonly evidence?: FiscalEvidence | undefined;
}

export interface RecordFiscalRejectionDto {
  readonly reason: string;
  readonly code?: string | undefined;
  readonly evidence?: FiscalEvidence | undefined;
}

export interface ListFiscalOperationsQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly status?: FiscalOperationStatus | undefined;
  readonly documentKind?: FiscalDocumentKind | undefined;
}
