import { ApplicationError } from "../shared/index.js";

/** Clasificacion operativa de un rechazo de integracion: reintentable o definitivo. */
export type WarrantyIntegrationErrorClassification = "pending" | "permanent";

/**
 * Errores de consumo de hechos externos y contratos de hechos de garantia.
 * `classification` permite al host distinguir dependencias pendientes (reintentar) de contratos
 * invalidos o versiones desconocidas (fallo permanente).
 */
export class WarrantyIntegrationError extends ApplicationError {
  readonly classification: WarrantyIntegrationErrorClassification;

  private constructor(
    message: string,
    name: string,
    classification: WarrantyIntegrationErrorClassification,
  ) {
    super(message, name);
    this.classification = classification;
  }

  static unsupportedTopic(topic: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `unsupported warranty fact topic ${topic}`,
      "UnsupportedWarrantyTopicError",
      "permanent",
    );
  }

  static unsupportedPayloadVersion(version: unknown): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `unsupported warranty fact payloadVersion ${String(version)}`,
      "UnsupportedWarrantyPayloadVersionError",
      "permanent",
    );
  }

  static unsupportedEventKind(kind: unknown): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `unsupported warranty fact eventKind ${String(kind)}`,
      "UnsupportedWarrantyEventKindError",
      "permanent",
    );
  }

  static companyMismatch(companyId: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `warranty fact company ${companyId} does not match the authorized company scope`,
      "WarrantyFactCompanyMismatchError",
      "permanent",
    );
  }

  static invalidEnvelope(detail: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `invalid warranty fact envelope: ${detail}`,
      "InvalidWarrantyEnvelopeError",
      "permanent",
    );
  }

  static invalidPayload(detail: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `invalid warranty fact payload: ${detail}`,
      "InvalidWarrantyFactError",
      "permanent",
    );
  }

  static invalidSnapshot(detail: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `invalid warranty policy snapshot: ${detail}`,
      "InvalidWarrantySnapshotError",
      "permanent",
    );
  }

  static pendingSellable(eventKind: string, factId: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `${eventKind} fact ${factId} has no sellableId; host must resolve it before registering a grant`,
      "WarrantyFactSellablePendingError",
      "pending",
    );
  }

  static pendingSnapshot(
    eventKind: string,
    factId: string,
    policyId: string | null,
  ): WarrantyIntegrationError {
    const policy = policyId === null ? "without policyId" : `for policy ${policyId}`;
    return new WarrantyIntegrationError(
      `${eventKind} fact ${factId} has no complete frozen snapshot ${policy}`,
      "WarrantyFactSnapshotPendingError",
      "pending",
    );
  }

  static pendingGrant(grantId: string): WarrantyIntegrationError {
    return new WarrantyIntegrationError(
      `grant ${grantId} is not registered yet for this fact`,
      "WarrantyFactGrantPendingError",
      "pending",
    );
  }
}
