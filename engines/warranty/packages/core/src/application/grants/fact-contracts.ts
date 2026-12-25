import { GrantId, InstantRules, Quantity, SellableId, UnitId } from "../../domain/index.js";
import { TextRules } from "../../domain/shared/rules/text.js";
import { WarrantyIntegrationError } from "../integration/index.js";
import { GrantApplicationError } from "./errors.js";
import type { GrantLifecycleCommandOptions } from "./lifecycle-commands.js";
import { runActivateGrant } from "./lifecycle-commands.js";
import type { WarrantyGrantStore } from "./ports.js";
import type { ActivationGrantFactInput, GrantCoverageDto, InvoiceGrantFactInput } from "./dto.js";

/**
 * Contrato de hecho de factura: activa una garantia con `startsOn: invoice` usando la fecha real
 * de la factura, un slice explicito y una clave idempotente estable. Si la garantia aun no existe
 * devuelve un error pendiente para que el host reintente.
 */
export async function runActivateFromInvoiceFact(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: InvoiceGrantFactInput,
): Promise<GrantCoverageDto> {
  requireContractObject(input, "activateFromInvoiceFact");
  const grantId = GrantId.from(input.grantId);
  const factId = requireContractText(input.factId, "factId");
  const sourceDocumentId = requireContractText(input.sourceDocumentId, "sourceDocumentId");
  const sourceLineId = optionalContractText(input.sourceLineId, "sourceLineId");
  const occurredAt = parseContractInstant(input.occurredAt, "occurredAt");
  const idempotencyKey = requireContractText(input.idempotencyKey, "idempotencyKey");
  const recordedAt = optionalContractText(input.recordedAt, "recordedAt");

  return store.run(store.scope, async () => {
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw WarrantyIntegrationError.pendingGrant(grantId.value);
    }
    const slice = assertGrantFactSlice(grant.subject, input.slice);
    return runActivateGrant(store, options, {
      grantId: grantId.value,
      startsAt: occurredAt.toISOString(),
      trigger: "invoice",
      fact: {
        producer: "billing",
        factKind: "invoice",
        factId,
        sourceDocumentId,
        ...(sourceLineId !== undefined ? { sourceLineId } : {}),
        ...(slice.kind === "unit" ? { unitId: slice.unitId.value } : {}),
      },
      idempotencyKey,
      ...(recordedAt !== undefined ? { recordedAt } : {}),
    });
  });
}

/**
 * Contrato de hecho de activacion: activa una garantia con `startsOn: activation` usando la fecha
 * real, el slice explicito y actor/motivo auditados. Si la garantia aun no existe queda pendiente.
 */
export async function runActivateFromActivationFact(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: ActivationGrantFactInput,
): Promise<GrantCoverageDto> {
  requireContractObject(input, "activateFromActivationFact");
  const grantId = GrantId.from(input.grantId);
  const factId = requireContractText(input.factId, "factId");
  const sourceDocumentId = optionalContractText(input.sourceDocumentId, "sourceDocumentId");
  const sourceLineId = optionalContractText(input.sourceLineId, "sourceLineId");
  const occurredAt = parseContractInstant(input.occurredAt, "occurredAt");
  const idempotencyKey = requireContractText(input.idempotencyKey, "idempotencyKey");
  const recordedAt = optionalContractText(input.recordedAt, "recordedAt");

  return store.run(store.scope, async () => {
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw WarrantyIntegrationError.pendingGrant(grantId.value);
    }
    const slice = assertGrantFactSlice(grant.subject, input.slice);
    return runActivateGrant(store, options, {
      grantId: grantId.value,
      startsAt: occurredAt.toISOString(),
      trigger: "activation",
      fact: {
        producer: "host",
        factKind: "activation",
        factId,
        ...(sourceDocumentId !== undefined ? { sourceDocumentId } : {}),
        ...(sourceLineId !== undefined ? { sourceLineId } : {}),
        ...(slice.kind === "unit" ? { unitId: slice.unitId.value } : {}),
      },
      actorId: input.actorId,
      reason: input.reason,
      idempotencyKey,
      ...(recordedAt !== undefined ? { recordedAt } : {}),
    });
  });
}

function requireContractObject(value: unknown, command: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw GrantApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function requireContractText(value: unknown, field: string): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw WarrantyIntegrationError.invalidPayload(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalContractText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (!TextRules.isNonEmptyText(value)) {
    throw WarrantyIntegrationError.invalidPayload(
      `${field} must be a non-empty string when present`,
    );
  }
  return value;
}

function parseContractInstant(value: unknown, field: string): Date {
  if (typeof value !== "string") {
    throw WarrantyIntegrationError.invalidPayload(`${field} must be an ISO UTC instant`);
  }
  try {
    return InstantRules.parseInstant(value, () =>
      WarrantyIntegrationError.invalidPayload(`${field} must be an ISO UTC instant`),
    );
  } catch (error) {
    if (error instanceof WarrantyIntegrationError) throw error;
    throw WarrantyIntegrationError.invalidPayload(`${field} must be an ISO UTC instant`);
  }
}

type ParsedGrantFactSlice =
  | {
      readonly kind: "quantity";
      readonly sellableId: SellableId;
      readonly quantity: Quantity;
    }
  | {
      readonly kind: "unit";
      readonly sellableId: SellableId;
      readonly unitId: UnitId;
    };

function assertGrantFactSlice(
  subject: {
    readonly kind: "quantity" | "unit";
    readonly sellableId: SellableId;
    readonly quantity: Quantity;
    readonly unitId?: UnitId;
  },
  slice: unknown,
): ParsedGrantFactSlice {
  if (typeof slice !== "object" || slice === null || Array.isArray(slice)) {
    throw WarrantyIntegrationError.invalidPayload("slice must be an object");
  }
  const record = slice as Record<string, unknown>;
  if (!TextRules.isNonEmptyText(record.sellableId)) {
    throw WarrantyIntegrationError.invalidPayload("slice sellableId must be a non-empty string");
  }
  const sellableId = SellableId.from(record.sellableId);
  if (!subject.sellableId.equals(sellableId)) {
    throw WarrantyIntegrationError.invalidPayload(
      "slice sellableId does not match the grant subject",
    );
  }
  if (record.kind === "quantity") {
    if (typeof record.quantity !== "string") {
      throw WarrantyIntegrationError.invalidPayload("quantity slice requires a decimal quantity");
    }
    let quantity: Quantity;
    try {
      quantity = Quantity.fromDecimal(record.quantity);
    } catch (error) {
      throw WarrantyIntegrationError.invalidPayload(
        `slice quantity must be a positive exact decimal: ${errorMessage(error)}`,
      );
    }
    if (subject.kind !== "quantity" || !subject.quantity.equals(quantity)) {
      throw WarrantyIntegrationError.invalidPayload(
        "quantity slice does not match the grant subject",
      );
    }
    return { kind: "quantity", sellableId, quantity };
  }
  if (record.kind === "unit") {
    if (!TextRules.isNonEmptyText(record.unitId)) {
      throw WarrantyIntegrationError.invalidPayload("unit slice requires a non-empty unitId");
    }
    const unitId = UnitId.from(record.unitId);
    if (subject.kind !== "unit" || subject.unitId === undefined || !subject.unitId.equals(unitId)) {
      throw WarrantyIntegrationError.invalidPayload("unit slice does not match the grant subject");
    }
    return { kind: "unit", sellableId, unitId };
  }
  throw WarrantyIntegrationError.invalidPayload("slice kind must be quantity or unit");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
