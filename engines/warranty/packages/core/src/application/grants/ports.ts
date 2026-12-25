import type {
  CompanyScope,
  CounterpartyId,
  Direction,
  EvidenceReference,
  GrantId,
  GrantSourceFact,
  PhysicalReference,
  SellableId,
  UnitId,
  WarrantyGrant,
} from "../../domain/index.js";
import type { GrantOrigin } from "../../domain/index.js";
import type { IdempotencyStore, UnitOfWork } from "../shared/index.js";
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

/** Superficie de comandos y consultas de garantias: repositorios, snapshots e idempotencia. */
export interface WarrantyGrantStore extends UnitOfWork {
  readonly scope: CompanyScope;
  readonly grants: WarrantyGrantRepository;
  readonly snapshots: WarrantyPolicySnapshotRepository;
  readonly idempotency: IdempotencyStore;
}
