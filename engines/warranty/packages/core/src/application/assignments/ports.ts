import type { AssignmentId, SellableId, WarrantyPolicyAssignment } from "../../domain/index.js";

export type AssignmentInsertResult =
  | { readonly status: "created"; readonly assignment: WarrantyPolicyAssignment }
  | { readonly status: "existing"; readonly assignment: WarrantyPolicyAssignment };

/**
 * Puerto de asignaciones de la empresa del ambito.
 * `insert` hace cumplir la unicidad logica por politica+sellable+tercero y devuelve la existencia
 * sin reemplazarla; `update` solo cambia el estado logico de una asignacion existente.
 */
export interface AssignmentRepository {
  insert(assignment: WarrantyPolicyAssignment): Promise<AssignmentInsertResult>;
  update(assignment: WarrantyPolicyAssignment): Promise<void>;
  findById(id: AssignmentId): Promise<WarrantyPolicyAssignment | null>;
  findBySellable(sellableId: SellableId): Promise<readonly WarrantyPolicyAssignment[]>;
}
