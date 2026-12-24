import {
  FiscalError,
  FiscalOperation,
  type FiscalDocumentKind,
  type Invoice,
  type Note,
} from "../../domain/index.js";
import type { OutboxStore } from "../shared/outbox/index.js";
import {
  buildFiscalIssueRequestFromInvoice,
  buildFiscalIssueRequestFromNote,
  fiscalDocumentKindOfNote,
  fiscalRequestPayload,
} from "./request.js";
import type { FiscalSeriesInfo } from "./ports.js";
import type { FiscalDocumentRegistrar } from "./ports.js";

export const FISCAL_AUTHORIZATION_REQUESTED_TOPIC = "billing.fiscal-authorization-requested";

export interface FiscalIssuanceContext extends FiscalDocumentRegistrar {
  readonly outbox: OutboxStore;
}

export type FiscalRegistrationDocument =
  | {
      readonly kind: "invoice";
      readonly document: Invoice;
      readonly series: FiscalSeriesInfo;
    }
  | {
      readonly kind: "note";
      readonly document: Note;
      readonly series: FiscalSeriesInfo;
    };

/** Registra el FiscalOperation en la misma UoW de la emision y encola la solicitud durable. */
export async function registerFiscalOperation(
  context: FiscalIssuanceContext,
  input: FiscalRegistrationDocument,
): Promise<FiscalOperation> {
  const documentId = input.document.id;
  const documentKind = documentKindOf(input);
  const setting = await context.settings.find(documentKind);
  const required = setting?.fiscalRequired ?? false;
  const operation = new FiscalOperation({
    operationId: documentId,
    documentId,
    documentKind,
    status: required ? "pending" : "not-required",
  });
  const insertion = await context.operations.insert(operation);
  if (insertion.status === "idTaken") {
    throw FiscalError.alreadyExists(documentId);
  }
  if (!required) return operation;
  const request =
    input.kind === "invoice"
      ? buildFiscalIssueRequestFromInvoice(input.document, input.series)
      : buildFiscalIssueRequestFromNote(input.document, input.series);
  await context.outbox.enqueue({
    id: `fiscal-authorization-requested:${documentId}`,
    topic: FISCAL_AUTHORIZATION_REQUESTED_TOPIC,
    aggregateId: documentId,
    idempotencyKey: `fiscal:${documentId}:requested`,
    payload: fiscalRequestPayload(request),
  });
  return operation;
}

function documentKindOf(input: FiscalRegistrationDocument): FiscalDocumentKind {
  if (input.kind === "note") return fiscalDocumentKindOfNote(input.document);
  return input.document.direction === "sale" ? "sale-invoice" : "purchase-invoice";
}
