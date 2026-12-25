import {
  POLICY_SNAPSHOT_SCHEMA_VERSION,
  PolicyId,
  WarrantyPolicySnapshot,
} from "../../domain/index.js";
import type { Direction } from "../../domain/index.js";
import type { GrantSubjectInput, RegisterGrantInput } from "../grants/index.js";
import type { WarrantyPolicySnapshotRepository } from "../policies/index.js";
import type { BillingWarrantyEventKind, DecodedBillingWarrantyFact } from "../integration/index.js";
import { WarrantyIntegrationError } from "../integration/index.js";

export type BillingGrantEventKind = "product-delivery" | "service-delivery" | "goods-receipt";

export function isReturnEventKind(
  kind: BillingWarrantyEventKind,
): kind is "customer-return" | "supplier-return" {
  return kind === "customer-return" || kind === "supplier-return";
}

export function grantDirectionForEventKind(kind: BillingGrantEventKind): Direction {
  return kind === "goods-receipt" ? "received" : "issued";
}

/**
 * Resuelve el snapshot congelado: primero acepta el snapshot completo traido en el mensaje
 * (`warrantyPolicy`/extras) y, si falta, busca la version congelada por policyId/policyVersion/
 * tracking en el repositorio. Nunca consulta la politica actual.
 */
export async function resolveBillingFactSnapshot(
  fact: DecodedBillingWarrantyFact,
  snapshots: WarrantyPolicySnapshotRepository,
): Promise<WarrantyPolicySnapshot> {
  if (hasCompleteSnapshotShape(fact.warrantyPolicy)) {
    let snapshot: WarrantyPolicySnapshot;
    try {
      snapshot = WarrantyPolicySnapshot.fromJSON(fact.warrantyPolicy);
    } catch (error) {
      throw WarrantyIntegrationError.invalidSnapshot(errorMessage(error));
    }
    if (snapshot.schemaVersion !== POLICY_SNAPSHOT_SCHEMA_VERSION) {
      throw WarrantyIntegrationError.invalidSnapshot(
        `unsupported schemaVersion ${snapshot.schemaVersion}`,
      );
    }
    if (snapshot.tracking !== fact.tracking) {
      throw WarrantyIntegrationError.invalidSnapshot(
        `snapshot tracking ${snapshot.tracking} does not match fact tracking ${fact.tracking}`,
      );
    }
    if (snapshot.policyId !== undefined && snapshot.policyVersion !== undefined) {
      const stored = await snapshots.findByVersion(
        snapshot.policyId,
        snapshot.policyVersion,
        snapshot.tracking,
      );
      if (stored !== null && !stored.equals(snapshot)) {
        throw WarrantyIntegrationError.invalidSnapshot(
          "complete snapshot conditions do not match the stored frozen snapshot",
        );
      }
    }
    return snapshot;
  }
  if (fact.policyId !== null && fact.policyVersion !== null) {
    const snapshot = await snapshots.findByVersion(
      PolicyId.from(fact.policyId),
      fact.policyVersion,
      fact.tracking,
    );
    if (snapshot !== null) {
      return snapshot;
    }
  }
  throw WarrantyIntegrationError.pendingSnapshot(fact.eventKind, fact.factId, fact.policyId);
}

/** Traduce un hecho de entrega/recepcion a la entrada de alta de garantia con snapshot congelado. */
export function mapBillingGrantInput(
  fact: DecodedBillingWarrantyFact,
  direction: Direction,
  snapshot: WarrantyPolicySnapshot,
  recordedAt: Date,
): RegisterGrantInput {
  if (fact.sellableId === null) {
    throw WarrantyIntegrationError.pendingSellable(fact.eventKind, fact.factId);
  }
  if (fact.partyId === null) {
    throw WarrantyIntegrationError.invalidPayload("partyId is required for grant facts");
  }
  if (snapshot.direction !== direction) {
    throw WarrantyIntegrationError.invalidSnapshot(
      `snapshot direction ${snapshot.direction} does not match ${direction}`,
    );
  }
  const sellableId = fact.sellableId;
  let subject: GrantSubjectInput;
  if (fact.tracking === "unit") {
    const unitId = fact.unitIds[0];
    if (unitId === undefined) {
      throw WarrantyIntegrationError.invalidPayload("unit tracking fact requires a unitId");
    }
    subject = { kind: "unit", sellableId, unitId };
  } else {
    subject = { kind: "quantity", sellableId, quantity: fact.quantity };
  }
  // La fecha real de entrega solo inicia garantias con startsOn delivery; otros disparadores
  // quedan pendientes hasta su hecho propio (factura, activacion o alta manual).
  const startsAt =
    snapshot.startsOn === "delivery" && fact.occurredAt !== null ? fact.occurredAt : null;
  return {
    direction,
    subject,
    counterpartyId: fact.partyId,
    snapshot: { source: "snapshot", snapshot: snapshot.toJSON() },
    sourceFact: {
      producer: fact.producer,
      factKind: fact.eventKind,
      factId: fact.factId,
      sourceDocumentId: fact.sourceDocumentId,
      sourceLineId: fact.sourceLineId,
      ...(subject.kind === "unit" ? { unitId: subject.unitId } : {}),
    },
    recordedAt: recordedAt.toISOString(),
    occurredAt: fact.occurredAt,
    startsAt,
    ...(snapshot.policyId === undefined
      ? {
          actorId: snapshot.customActorId ?? "billing",
          reason: snapshot.customReason ?? `billing ${fact.eventKind} ${fact.factId}`,
        }
      : {}),
  };
}

function hasCompleteSnapshotShape(policy: Readonly<Record<string, unknown>>): boolean {
  const required = [
    "schemaVersion",
    "name",
    "direction",
    "startsOn",
    "term",
    "coverage",
    "replacementPolicy",
    "tracking",
  ];
  return required.every((key) => policy[key] !== undefined && policy[key] !== null);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
