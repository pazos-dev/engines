import type { WarrantyPolicyAssignment } from "../../domain/index.js";
import type { AssignmentDto } from "./dto.js";

export function assignmentToDto(assignment: WarrantyPolicyAssignment): AssignmentDto {
  return {
    id: assignment.id.value,
    policyId: assignment.policyId.value,
    sellableId: assignment.sellableId.value,
    ...(assignment.counterpartyId !== undefined
      ? { counterpartyId: assignment.counterpartyId.value }
      : {}),
    active: assignment.active,
  };
}
