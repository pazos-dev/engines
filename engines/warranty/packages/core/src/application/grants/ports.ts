import type {
  CompanyScope,
  CounterpartyId,
  Direction,
  EvidenceReference,
  GrantActivationFact,
  GrantCancellation,
  GrantDateCorrection,
  GrantId,
  GrantLifecycle,
  GrantSourceFact,
  PhysicalReference,
  Quantity,
  SellableId,
  UnitId,
  WarrantyGrant,
} from "../../domain/index.js";
import type { GrantOrigin } from "../../domain/index.js";
import type { IdempotencyStore, OutboxStore, UnitOfWork } from "../shared/index.js";
import type { ClaimRepository } from "../claims/index.js";
import type { WarrantyPolicySnapshotRepository } from "../policies/index.js";

export type GrantInsertResult =
  | {
      readonly status: "created";
      readonly grant: WarrantyGrant;
      readonly registrationFingerprint: string;
    }
  | {
      readonly status: "existing";
      readonly grant: WarrantyGrant;
      readonly registrationFingerprint: string | null;
    };

export interface GrantListCriteria {
  readonly direction?: Direction;
  readonly sellableId?: SellableId;
  readonly counterpartyId?: CounterpartyId;
  readonly unitId?: UnitId;
  readonly origin?: GrantOrigin;
  readonly sourceDocumentId?: string;
  readonly physicalReference?: PhysicalReference;
}

export interface GrantEvidenceRemoval {
  readonly documentId: string;
  readonly removedAt: Date;
  readonly actorId: string;
  readonly reason: string;
}

/**
 * Puerto de garantias de la empresa del ambito.
 * `insert` hace cumplir la identidad unica y el hecho de origen durable; un conflicto de fuente
 * devuelve la garantia existente para que la aplicacion compare el payload y decida replay o error.
 */
export interface WarrantyGrantRepository {
  /** Persiste el alta junto a su fingerprint original inmutable; un hecho ya existente lo devuelve. */
  insert(grant: WarrantyGrant, registrationFingerprint: string): Promise<GrantInsertResult>;
  findById(id: GrantId): Promise<WarrantyGrant | null>;
  findBySourceFact(sourceFact: GrantSourceFact): Promise<WarrantyGrant | null>;
  list(criteria?: GrantListCriteria): Promise<readonly WarrantyGrant[]>;
  addEvidence(grantId: GrantId, evidence: EvidenceReference): Promise<WarrantyGrant>;
  removeEvidence(grantId: GrantId, removal: GrantEvidenceRemoval): Promise<WarrantyGrant>;
}

/**
 * Hechos append-only del ciclo de vida de una garantia.
 * `loadForUpdate` serializa por grant las transiciones de comando; `load` es lectura pura.
 */
export interface GrantInvoiceSliceFact {
  readonly grantId: GrantId;
  readonly factId: string;
  readonly sourceDocumentId: string;
  readonly sourceLineId?: string;
  readonly quantity?: Quantity;
  readonly unitId?: UnitId;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

export interface GrantLifecycleRepository {
  load(grantId: GrantId): Promise<GrantLifecycle>;
  loadForUpdate(grantId: GrantId): Promise<GrantLifecycle>;
  insertActivation(fact: GrantActivationFact): Promise<"created" | "existing">;
  insertDateCorrection(correction: GrantDateCorrection): Promise<void>;
  insertCancellation(cancellation: GrantCancellation): Promise<"created" | "existing">;
  listInvoiceSlices(grantId: GrantId): Promise<readonly GrantInvoiceSliceFact[]>;
  insertInvoiceSlice(slice: GrantInvoiceSliceFact): Promise<"created" | "existing">;
}

/**
 * Punto de extension para T10.10+: si existen reclamos/ejecuciones incompatibles, la
 * implementacion bloquea correcciones de fechas con un error tipado antes de persistirlas.
 */
export interface GrantDateCorrectionGuard {
  assertDatesCorrectionAllowed(grantId: GrantId, nextStartsAt: Date): Promise<void>;
}

/** Superficie de comandos y consultas de garantias: repositorios, snapshots e idempotencia. */
export interface WarrantyGrantStore extends UnitOfWork {
  readonly scope: CompanyScope;
  readonly grants: WarrantyGrantRepository;
  readonly claims: ClaimRepository;
  readonly lifecycle: GrantLifecycleRepository;
  readonly snapshots: WarrantyPolicySnapshotRepository;
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxStore;
}
