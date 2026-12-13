import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { MembershipId } from "../shared/value-objects/membership-id.js";
import type { RoleId } from "../shared/value-objects/role-id.js";
import type { UserId } from "../shared/value-objects/user-id.js";

/**
 * Estados de la membresia (D30). `removed` es terminal: suspender es reversible, la baja no. La
 * membresia no se borra nunca (D41), se da de baja.
 */
export type MembershipStatus = "active" | "suspended" | "removed";

export interface MembershipProps {
  readonly id: MembershipId;
  readonly companyId: CompanyId;
  readonly userId: UserId;
  readonly status?: MembershipStatus;
  /** Roles asignados hoy (`membership_role`, S19). Un rol que falta no concede nada. */
  readonly roleIds?: readonly RoleId[];
}
