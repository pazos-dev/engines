import type { Note, NoteLine } from "../../domain/index.js";
import type { NoteDto, NoteLineDto, NoteTotalsDto } from "./dto.js";
import { toPartyDto } from "./mappers.js";

export function toNoteDto(note: Note): NoteDto {
  return Object.freeze({
    id: note.id,
    kind: note.kind,
    status: note.status,
    direction: note.direction,
    sourceInvoiceId: note.sourceInvoiceId,
    counterparty: toPartyDto(note.counterparty),
    currency: note.currency,
    pricesIncludeTaxes: note.pricesIncludeTaxes,
    issuerSnapshot: note.issuerSnapshot.value,
    supplierVoucher:
      note.supplierVoucher === null
        ? null
        : Object.freeze({
            typeCode: note.supplierVoucher.typeCode,
            series: note.supplierVoucher.series,
            number: note.supplierVoucher.number,
          }),
    seriesId: note.seriesId,
    number: note.number,
    issuedAt: new Date(note.issuedAt.getTime()),
    accountingDate: note.accountingDate,
    reason: note.reason,
    actorId: note.actorId,
    returnId: note.returnId,
    lines: Object.freeze(note.lines.map(toNoteLineDto)),
    totals: toNoteTotalsDto(note.totals),
  });
}

function toNoteLineDto(line: NoteLine): NoteLineDto {
  return Object.freeze({
    invoiceLineId: line.invoiceLineId,
    sourceLineTotal: line.sourceLineTotal,
    amount: line.amount,
    net: line.net,
    taxes: Object.freeze([...line.taxes]),
    totalTax: line.totalTax,
    total: line.total,
    snapshot: line.snapshot,
  });
}

function toNoteTotalsDto(totals: Note["totals"]): NoteTotalsDto {
  return Object.freeze({
    net: totals.net,
    taxes: totals.taxes,
    total: totals.total,
  });
}
