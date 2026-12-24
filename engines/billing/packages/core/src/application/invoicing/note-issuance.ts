import {
  CreditNote,
  DebitNote,
  IntegrationError,
  NoteError,
  PaymentObligation,
  PostingJobBuilder,
  type Note,
  type NoteKind,
} from "../../domain/index.js";
import { utcDateOf } from "../../domain/shared/rules/iso-date.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { buildPostingRequestedMessage } from "../integration/index.js";
import { registerFiscalOperation } from "../fiscal/index.js";
import { IdempotencyError } from "../shared/index.js";
import type { IssueNoteDto, NoteDto } from "./dto.js";
import { toNoteDto } from "./note-mappers.js";
import { buildNoteOutboxMessage, buildPurchaseNoteCostOutboxMessage } from "./note-outbox.js";
import {
  allocateLines,
  normalizeForFingerprint,
  normalizeSeriesId,
  requireClockDate,
  requireIdempotencyKey,
  requireIsoDate,
  requireText,
  resolveLines,
  resolveNoteSeries,
  resolveReturnId,
  storedNoteId,
} from "./note-resolution.js";
import type { NoteIssuanceContext } from "./ports.js";

const ISSUE_SCOPE = "invoicing";

/** Emite una nota de credito o debito inmutable en la UoW activa con idempotencia y outbox. */
export async function issueNote(
  context: NoteIssuanceContext,
  kind: NoteKind,
  dto: IssueNoteDto,
): Promise<NoteDto> {
  if (typeof dto !== "object" || dto === null) {
    throw NoteError.invalidId();
  }
  const id = requireText(dto.id, NoteError.invalidId);
  const invoiceId = requireText(dto.invoiceId, NoteError.invalidSourceInvoiceId);
  const idempotencyKey = requireIdempotencyKey(dto.idempotencyKey);
  const reason = requireText(dto.reason, NoteError.invalidReason);
  const actorId = requireText(dto.actorId, NoteError.invalidActor);
  if (!Array.isArray(dto.lines) || dto.lines.length === 0) {
    throw NoteError.invalidLines("a note needs at least one line");
  }
  const operation = kind === "credit" ? "issue-credit-note" : "issue-debit-note";
  const parts = { scope: ISSUE_SCOPE, operation, key: idempotencyKey };
  const fingerprint = sha256Hex(
    canonicalJson(
      normalizeForFingerprint({
        id,
        kind,
        invoiceId,
        reason,
        actorId,
        seriesId: dto.seriesId ?? null,
        returnId: dto.returnId ?? null,
        accountingDate: dto.accountingDate ?? null,
        dueDate: dto.dueDate ?? null,
        lines: dto.lines,
      }),
    ),
  );
  const claim = await context.idempotency.claim({ ...parts, fingerprint });
  if (claim.status === "replayed") {
    const storedId = storedNoteId(claim.result, claim.resultRef);
    const existing = storedId === null ? null : await context.notes.findById(storedId);
    if (existing === null) {
      throw IdempotencyError.recordIncomplete(operation);
    }
    return toNoteDto(existing);
  }

  const invoice = await context.invoices.findById(invoiceId);
  if (invoice === null) {
    throw NoteError.sourceInvoiceNotFound(invoiceId);
  }
  if (invoice.status !== "issued") {
    throw NoteError.sourceInvoiceNotIssued(invoice.id, invoice.status);
  }
  const returnId = await resolveReturnId(context, dto.returnId, invoice);
  const resolved = resolveLines(invoice, dto);
  const allocations = await allocateLines(context, kind, invoice, resolved);
  const issuedAt = requireClockDate(context.clock.now());
  const accountingDate =
    dto.accountingDate === undefined
      ? utcDateOf(issuedAt)
      : requireIsoDate(dto.accountingDate, "accountingDate");
  const dueDate =
    dto.dueDate === undefined ? accountingDate : requireIsoDate(dto.dueDate, "dueDate");
  const seriesId = normalizeSeriesId(dto.seriesId);
  const resolvedSeries = await resolveNoteSeries(context, invoice, kind, seriesId);
  const number = resolvedSeries.number;
  const props = {
    id,
    direction: invoice.direction,
    sourceInvoiceId: invoice.id,
    status: "issued" as const,
    counterparty: invoice.counterparty,
    currency: invoice.currency,
    pricesIncludeTaxes: invoice.pricesIncludeTaxes,
    issuerSnapshot: invoice.issuerSnapshot,
    supplierVoucher: invoice.supplierVoucher,
    seriesId,
    number,
    issuedAt,
    accountingDate,
    reason,
    actorId,
    returnId,
    lines: allocations.map((allocation) => allocation.line),
  };
  const note: Note = kind === "credit" ? new CreditNote(props) : new DebitNote(props);
  const insertion = await context.noteWriter.insert(note);
  if (insertion.status === "idTaken") {
    throw NoteError.alreadyExists(note.id);
  }
  if (insertion.status === "duplicateNumber") {
    throw NoteError.duplicateNumber(insertion.detail);
  }
  if (kind === "credit") {
    await context.creditAccumulator.save(
      allocations.map((allocation) => {
        const state = allocation.state;
        if (state === null) {
          throw new Error("invariant: credit allocation is missing its accumulator state");
        }
        return state;
      }),
    );
  }
  const obligation = new PaymentObligation({
    id: `${note.id}#1`,
    invoiceId: null,
    noteId: note.id,
    direction: note.direction === "sale" ? "receivable" : "payable",
    partyId: note.counterparty.partyId,
    amount: note.totals.total,
    dueDate,
    kind: kind === "credit" ? "credit-note" : "debit-note",
    sequence: 1,
  });
  await context.obligations.insertAll([obligation]);
  await context.outbox.enqueue(buildNoteOutboxMessage(note, obligation, dueDate));
  if (note.direction === "purchase") {
    const costMessage = buildPurchaseNoteCostOutboxMessage(note, invoice);
    if (costMessage !== null) {
      await context.outbox.enqueue(costMessage);
    }
  }
  const postingJob = PostingJobBuilder.fromNote(note);
  const postingInsertion = await context.postingJobs.insert(postingJob);
  if (postingInsertion.status === "idTaken") {
    throw IntegrationError.jobAlreadyExists(postingJob.factId);
  }
  await context.outbox.enqueue(buildPostingRequestedMessage(postingJob));
  await registerFiscalOperation(
    {
      settings: context.fiscalSettings,
      operations: context.fiscalOperations,
      outbox: context.outbox,
    },
    { kind: "note", document: note, series: resolvedSeries.series },
  );
  const done = await context.idempotency.complete({
    ...parts,
    claimId: claim.claimId,
    resultRef: note.id,
    result: { noteId: note.id },
  });
  if (!done) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return toNoteDto(note);
}
