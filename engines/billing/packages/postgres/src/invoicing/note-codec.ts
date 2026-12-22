import { Money } from "@pazos-dev/money";
import { NoteLine } from "@pazos-dev/billing-core";
import type { NoteLine as NoteLineEntity } from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeMinorUnits } from "../persistence/index.js";
import {
  decodeInvoiceLineSnapshot,
  decodeUsageTax,
  encodeInvoiceLineSnapshot,
  encodeUsageTaxes,
} from "./invoice-codec.js";

interface NoteLineRow {
  readonly note_id: string;
  readonly invoice_line_id: string;
  readonly source_total_minor: string;
  readonly amount_minor: string;
  readonly net_minor: string;
  readonly taxes_minor: string;
  readonly snapshot: unknown;
  readonly taxes: unknown;
}

export function encodeNoteSnapshot(line: NoteLineEntity): string {
  return JSON.stringify(encodeInvoiceLineSnapshot(line.snapshot));
}

export function encodeNoteTaxes(line: NoteLineEntity): string {
  return JSON.stringify(encodeUsageTaxes(line.taxes));
}

export function mapNoteLine(row: NoteLineRow): NoteLineEntity {
  const snapshot = decodeInvoiceLineSnapshot(row.snapshot);
  const currency = snapshot.price.applied.currency;
  const taxes = decodeTaxes(row.taxes);
  return new NoteLine({
    invoiceLineId: row.invoice_line_id,
    sourceLineTotal: Money.fromMinorUnits(decodeMinorUnits(row.source_total_minor), currency),
    amount: Money.fromMinorUnits(decodeMinorUnits(row.amount_minor), currency),
    net: Money.fromMinorUnits(decodeMinorUnits(row.net_minor), currency),
    taxes,
    snapshot,
  });
}

function decodeTaxes(value: unknown): ReturnType<typeof decodeUsageTax>[] {
  if (!Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue("note_lines.taxes", "expected an array");
  }
  return value.map((entry) => decodeUsageTax(entry));
}
