import {
  FISCAL_DOCUMENT_KINDS,
  FISCAL_OPERATION_STATUSES,
  FiscalError,
  type DocumentSeriesNumbering,
  type FiscalDocumentKind,
  type FiscalOperationStatus,
} from "../../domain/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type { FiscalOperationDto, FiscalSettingDto, ListFiscalOperationsQuery } from "./dto.js";
import { defaultFiscalSettingDto, toFiscalOperationDto, toFiscalSettingDto } from "./mappers.js";
import type { FiscalOperationFilter, FiscalOperationReader, FiscalSettingReader } from "./ports.js";

/** Consultas CQRS del estado fiscal, su listado keyset y la configuracion por tipo. */
export class FiscalQueries {
  private constructor() {}

  static async getFiscalStatus(
    reader: FiscalOperationReader,
    rawDocumentId: string,
  ): Promise<FiscalOperationDto | null> {
    const documentId = requireDocumentId(rawDocumentId);
    const operation = await reader.findById(documentId);
    return operation === null ? null : toFiscalOperationDto(operation);
  }

  static async listFiscalOperations(
    reader: FiscalOperationReader,
    query: ListFiscalOperationsQuery,
  ): Promise<KeysetPage<FiscalOperationDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = operationFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toFiscalOperationDto)),
      nextCursor: hasMore && last !== undefined ? last.operationId : null,
    });
  }

  static async getFiscalSetting(
    reader: FiscalSettingReader,
    rawDocumentKind: string,
  ): Promise<FiscalSettingDto> {
    const documentKind = requireDocumentKind(rawDocumentKind);
    const setting = await reader.find(documentKind);
    return setting === null ? defaultFiscalSettingDto(documentKind) : toFiscalSettingDto(setting);
  }

  static async listFiscalSettings(
    reader: FiscalSettingReader,
  ): Promise<readonly FiscalSettingDto[]> {
    const settings = await reader.list();
    return Object.freeze(settings.map(toFiscalSettingDto));
  }
}

function operationFilter(query: ListFiscalOperationsQuery): FiscalOperationFilter {
  if (query.status !== undefined && !FISCAL_OPERATION_STATUSES.includes(query.status)) {
    throw FiscalError.invalidFilter(`unsupported status ${String(query.status)}`);
  }
  if (
    query.documentKind !== undefined &&
    !FISCAL_DOCUMENT_KINDS.includes(query.documentKind as FiscalDocumentKind)
  ) {
    throw FiscalError.invalidFilter(`unsupported documentKind ${String(query.documentKind)}`);
  }
  return {
    ...(query.status === undefined ? {} : { status: query.status as FiscalOperationStatus }),
    ...(query.documentKind === undefined
      ? {}
      : { documentKind: query.documentKind as FiscalDocumentKind }),
  };
}

function requireDocumentId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw FiscalError.invalidDocumentId();
  }
  return value.trim();
}

function requireDocumentKind(value: unknown): FiscalDocumentKind {
  if (typeof value !== "string" || !FISCAL_DOCUMENT_KINDS.includes(value as FiscalDocumentKind)) {
    throw FiscalError.invalidDocumentKind(value);
  }
  return value as FiscalDocumentKind;
}

export type { DocumentSeriesNumbering };
