import { DocumentSeries, DocumentSeriesError } from "../../domain/index.js";
import type {
  DocumentSeriesDto,
  RegisterDocumentSeriesDto,
  SetDocumentSeriesActiveDto,
} from "./dto.js";
import { toDocumentSeriesDto } from "./mappers.js";
import type {
  DocumentSeriesNumberingStore,
  DocumentSeriesReader,
  DocumentSeriesWriter,
} from "./ports.js";

/** Comandos CQRS de configuracion y numeracion de series documentales. */
export class DocumentSeriesCommands {
  private constructor() {}

  static async register(
    writer: DocumentSeriesWriter,
    dto: RegisterDocumentSeriesDto,
  ): Promise<DocumentSeriesDto> {
    const series = new DocumentSeries({
      id: dto.id,
      documentType: dto.documentType,
      seriesCode: dto.seriesCode,
      numbering: dto.numbering,
      ...(dto.rangeFrom === undefined ? {} : { rangeFrom: dto.rangeFrom }),
      ...(dto.rangeTo === undefined ? {} : { rangeTo: dto.rangeTo }),
      ...(dto.active === undefined ? {} : { active: dto.active }),
    });
    const insertion = await writer.insert(series);
    if (insertion.status === "idTaken") {
      throw DocumentSeriesError.alreadyExists(series.id);
    }
    if (insertion.status === "codeTaken") {
      throw DocumentSeriesError.codeTaken(series.documentType, series.seriesCode);
    }
    return toDocumentSeriesDto(series);
  }

  static async setActive(
    reader: DocumentSeriesReader,
    writer: DocumentSeriesWriter,
    dto: SetDocumentSeriesActiveDto,
  ): Promise<DocumentSeriesDto> {
    const seriesId = requireSeriesId(dto.seriesId);
    const current = await reader.findById(seriesId);
    if (current === null) {
      throw DocumentSeriesError.notFound(seriesId);
    }
    const next = current.setActive(dto.active);
    const outcome = await writer.setActive(next);
    if (outcome === "notFound") {
      throw DocumentSeriesError.notFound(seriesId);
    }
    return toDocumentSeriesDto(next);
  }

  static async assignNextNumber(
    numbering: DocumentSeriesNumberingStore,
    seriesId: string,
  ): Promise<number> {
    return numbering.assignNextNumber(requireSeriesId(seriesId));
  }
}

function requireSeriesId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw DocumentSeriesError.invalidId();
  }
  return value.trim();
}
