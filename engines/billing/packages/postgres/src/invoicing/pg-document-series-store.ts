import { DocumentSeries, DocumentSeriesError } from "@pazos-dev/billing-core";
import type {
  DocumentSeriesInsertion,
  DocumentSeriesNumberingStore,
  DocumentSeriesReader,
  DocumentSeriesUpdateOutcome,
  DocumentSeriesWriter,
  DocumentType,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";

interface DocumentSeriesRow {
  readonly id: string;
  readonly document_type: string;
  readonly series_code: string;
  readonly numbering: string;
  readonly range_from: number;
  readonly range_to: number;
  readonly active: boolean;
}

const SERIES_COLUMNS = "id, document_type, series_code, numbering, range_from, range_to, active";

/** Repositorio Postgres de series documentales con contador local bloqueado por fila. */
export class PgDocumentSeriesStore
  implements DocumentSeriesReader, DocumentSeriesWriter, DocumentSeriesNumberingStore
{
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(series: DocumentSeries): Promise<DocumentSeriesInsertion> {
    const scope = this.#session.requireScope();
    const nextNumber = series.numbering === "internal" ? series.rangeFrom : null;
    try {
      await this.#session.query(
        `insert into billing.document_series
           (company_id, id, document_type, series_code, numbering, range_from, range_to,
            next_number, active)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          scope.companyId,
          series.id,
          series.documentType,
          series.seriesCode,
          series.numbering,
          series.rangeFrom,
          series.rangeTo,
          nextNumber,
          series.active,
        ],
      );
    } catch (error) {
      const code = postgresErrorCode(error);
      const constraint = postgresConstraint(error);
      if (code === "23505" && constraint === "document_series_pkey") {
        return { status: "idTaken" };
      }
      if (code === "23505" && constraint === "document_series_code_unique") {
        return { status: "codeTaken" };
      }
      throw error;
    }
    return { status: "inserted" };
  }

  async setActive(series: DocumentSeries): Promise<DocumentSeriesUpdateOutcome> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query(
      `update billing.document_series
          set active = $3, updated_at = now()
        where company_id = $1 and id = $2`,
      [scope.companyId, series.id, series.active],
    );
    return (updated.rowCount ?? 0) === 1 ? "updated" : "notFound";
  }

  async findById(id: string): Promise<DocumentSeries | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<DocumentSeriesRow>(
      `select ${SERIES_COLUMNS} from billing.document_series where id = $1`,
      [id],
    );
    const row = rows[0];
    return row === undefined ? null : mapSeries(row);
  }

  async list(): Promise<readonly DocumentSeries[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<DocumentSeriesRow>(
      `select ${SERIES_COLUMNS} from billing.document_series order by id asc`,
    );
    return rows.map(mapSeries);
  }

  async assignNextNumber(seriesId: string): Promise<number> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query<{ readonly assigned_number: number }>(
      `update billing.document_series
          set next_number = next_number + 1, updated_at = now()
        where company_id = $1
          and id = $2
          and numbering = 'internal'
          and active = true
          and next_number is not null
          and next_number <= range_to
        returning (next_number - 1) as assigned_number`,
      [scope.companyId, seriesId],
    );
    const assigned = updated.rows[0];
    if (assigned !== undefined) {
      return assigned.assigned_number;
    }
    const { rows } = await this.#session.query<{
      readonly numbering: string;
      readonly active: boolean;
      readonly next_number: number | null;
      readonly range_to: number;
    }>(
      `select numbering, active, next_number, range_to
         from billing.document_series
        where company_id = $1 and id = $2`,
      [scope.companyId, seriesId],
    );
    const row = rows[0];
    if (row === undefined) {
      throw DocumentSeriesError.notFound(seriesId);
    }
    if (row.numbering !== "internal") {
      throw DocumentSeriesError.externalNumberingUnsupported(seriesId);
    }
    if (!row.active) {
      throw DocumentSeriesError.inactive(seriesId);
    }
    if (row.next_number === null || row.next_number > row.range_to) {
      throw DocumentSeriesError.exhausted(seriesId);
    }
    throw BillingPostgresError.invalidRow(
      `series ${seriesId} could not assign a number in an eligible state`,
    );
  }
}

function mapSeries(row: DocumentSeriesRow): DocumentSeries {
  if (row.numbering !== "internal" && row.numbering !== "external") {
    throw BillingPostgresError.invalidStoredValue(
      "document_series.numbering",
      "unsupported numbering",
    );
  }
  const documentType = row.document_type as DocumentType;
  return new DocumentSeries({
    id: row.id,
    documentType,
    seriesCode: row.series_code,
    numbering: row.numbering,
    rangeFrom: row.range_from,
    rangeTo: row.range_to,
    active: row.active,
  });
}

function postgresErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function postgresConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("constraint" in error)) {
    return undefined;
  }
  const constraint = (error as { readonly constraint?: unknown }).constraint;
  return typeof constraint === "string" ? constraint : undefined;
}
