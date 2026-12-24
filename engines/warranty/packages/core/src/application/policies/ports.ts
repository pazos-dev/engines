import type {
  CompanyScope,
  Direction,
  PolicyId,
  WarrantyPolicy,
  WarrantyPolicySnapshot,
} from "../../domain/index.js";
import type { AssignmentRepository } from "../assignments/ports.js";
import type { UnitOfWork } from "../shared/index.js";

export interface PolicyListCriteria {
  readonly direction?: Direction;
  readonly activeOnly?: boolean;
  readonly policyIds?: readonly PolicyId[];
}

/**
 * Puerto de politicas de la empresa del ambito.
 * `update` reemplaza solo si la version actual coincide con `expectedVersion` y conserva la
 * version monotona que trae la entidad; toda mutacion, incluida baja/reactivacion, avanza la version.
 */
export interface WarrantyPolicyRepository {
  insert(policy: WarrantyPolicy): Promise<void>;
  update(policy: WarrantyPolicy, expectedVersion: number): Promise<void>;
  findById(id: PolicyId): Promise<WarrantyPolicy | null>;
  list(criteria?: PolicyListCriteria): Promise<readonly WarrantyPolicy[]>;
}

/** Puerto de snapshots congelados, unicos por politica y version. */
export interface WarrantyPolicySnapshotRepository {
  insert(snapshot: WarrantyPolicySnapshot): Promise<void>;
  findByVersion(policyId: PolicyId, policyVersion: number): Promise<WarrantyPolicySnapshot | null>;
}

export interface WarrantyPolicyRepositories {
  readonly policies: WarrantyPolicyRepository;
  readonly assignments: AssignmentRepository;
  readonly snapshots: WarrantyPolicySnapshotRepository;
}

/**
 * Superficie de comandos y consultas: repositorios de la empresa del ambito y la unidad de
 * trabajo compartida que serializa la transaccion y revierte ante error.
 */
export interface WarrantyPolicyStore extends WarrantyPolicyRepositories, UnitOfWork {
  readonly scope: CompanyScope;
}
