import { DocumentSeriesError } from "./document-series-error.js";

export type DocumentType =
  | "sale-invoice"
  | "sale-credit-note"
  | "sale-debit-note"
  | "purchase-invoice"
  | "purchase-credit-note"
  | "purchase-debit-note";
export type DocumentSeriesNumbering = "internal" | "external";

export const DEFAULT_SERIES_RANGE_FROM = 1;
export const DEFAULT_SERIES_RANGE_TO = 999_999_999;

const DOCUMENT_TYPES: readonly DocumentType[] = [
  "sale-invoice",
  "sale-credit-note",
  "sale-debit-note",
  "purchase-invoice",
  "purchase-credit-note",
  "purchase-debit-note",
];

export interface DocumentSeriesProps {
  readonly id: string;
  readonly documentType: DocumentType;
  readonly seriesCode: string;
  readonly numbering: DocumentSeriesNumbering;
  readonly rangeFrom?: number | undefined;
  readonly rangeTo?: number | undefined;
  readonly active?: boolean | undefined;
}

/** Serie documental configurada por empresa y tipo, con rango numerico local o externo. */
export class DocumentSeries {
  readonly id: string;
  readonly documentType: DocumentType;
  readonly seriesCode: string;
  readonly numbering: DocumentSeriesNumbering;
  readonly rangeFrom: number;
  readonly rangeTo: number;
  readonly active: boolean;

  constructor(props: DocumentSeriesProps) {
    if (typeof props !== "object" || props === null) {
      throw DocumentSeriesError.invalidId();
    }
    this.id = requireText(props.id, DocumentSeriesError.invalidId);
    if (!DOCUMENT_TYPES.includes(props.documentType)) {
      throw DocumentSeriesError.invalidType(props.documentType);
    }
    this.documentType = props.documentType;
    this.seriesCode = requireText(props.seriesCode, DocumentSeriesError.invalidCode);
    if (props.numbering !== "internal" && props.numbering !== "external") {
      throw DocumentSeriesError.invalidNumbering(props.numbering);
    }
    this.numbering = props.numbering;
    this.rangeFrom = parseRangeBound(props.rangeFrom ?? DEFAULT_SERIES_RANGE_FROM, "rangeFrom");
    this.rangeTo = parseRangeBound(props.rangeTo ?? DEFAULT_SERIES_RANGE_TO, "rangeTo");
    if (this.rangeFrom > this.rangeTo) {
      throw DocumentSeriesError.invalidRange("rangeFrom must not exceed rangeTo");
    }
    const active = props.active ?? true;
    if (typeof active !== "boolean") {
      throw DocumentSeriesError.invalidActive();
    }
    this.active = active;
    Object.freeze(this);
  }

  setActive(active: unknown): DocumentSeries {
    if (typeof active !== "boolean") {
      throw DocumentSeriesError.invalidActive();
    }
    return new DocumentSeries({
      id: this.id,
      documentType: this.documentType,
      seriesCode: this.seriesCode,
      numbering: this.numbering,
      rangeFrom: this.rangeFrom,
      rangeTo: this.rangeTo,
      active,
    });
  }
}

function requireText(value: unknown, create: () => DocumentSeriesError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}

function parseRangeBound(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > DEFAULT_SERIES_RANGE_TO
  ) {
    throw DocumentSeriesError.invalidRange(
      `${field} must be an integer between 1 and ${String(DEFAULT_SERIES_RANGE_TO)}`,
    );
  }
  return value;
}
