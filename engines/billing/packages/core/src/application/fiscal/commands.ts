import { FiscalError, FiscalSetting } from "../../domain/index.js";
import type {
  RecordFiscalAuthorizationDto,
  RecordFiscalRejectionDto,
  SetFiscalSettingDto,
} from "./dto.js";
import { toFiscalSettingDto } from "./mappers.js";
import type {
  FiscalDocumentNumberStore,
  FiscalOperationReader,
  FiscalOperationWriter,
  FiscalSettingWriter,
  FiscalWorkerContext,
} from "./ports.js";
import {
  markRequesting,
  recordAuthorization,
  recordRejection,
  type FiscalOperationDtoResult,
} from "./transition-helpers.js";
import { processFiscalOperation } from "./worker.js";

/** Comandos CQRS de configuracion fiscal, transiciones y conciliacion con el adaptador. */
export class FiscalCommands {
  private constructor() {}

  static async setFiscalSetting(
    writer: FiscalSettingWriter,
    dto: SetFiscalSettingDto,
  ): Promise<ReturnType<typeof toFiscalSettingDto>> {
    if (typeof dto !== "object" || dto === null) {
      throw FiscalError.invalidSetting("expected an object");
    }
    const setting = new FiscalSetting({
      documentKind: dto.documentKind,
      fiscalRequired: dto.fiscalRequired,
    });
    await writer.set(setting);
    return toFiscalSettingDto(setting);
  }

  static markFiscalRequesting(
    reader: FiscalOperationReader,
    writer: FiscalOperationWriter,
    rawDocumentId: string,
  ): Promise<FiscalOperationDtoResult> {
    return markRequesting(reader, writer, rawDocumentId);
  }

  static recordFiscalAuthorization(
    reader: FiscalOperationReader,
    writer: FiscalOperationWriter,
    documents: FiscalDocumentNumberStore,
    rawDocumentId: string,
    dto: RecordFiscalAuthorizationDto,
  ): Promise<FiscalOperationDtoResult> {
    return recordAuthorization(reader, writer, documents, rawDocumentId, dto);
  }

  static recordFiscalRejection(
    reader: FiscalOperationReader,
    writer: FiscalOperationWriter,
    rawDocumentId: string,
    dto: RecordFiscalRejectionDto,
  ): Promise<FiscalOperationDtoResult> {
    return recordRejection(reader, writer, rawDocumentId, dto);
  }

  static processFiscalOperation(
    context: FiscalWorkerContext,
    rawDocumentId: string,
  ): Promise<FiscalOperationDtoResult> {
    return processFiscalOperation(context, rawDocumentId);
  }
}
