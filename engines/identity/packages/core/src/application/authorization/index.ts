export { ActorContext, actorReferenceOf, resolveActorContext } from "./actor-context.js";
export type { ActorContextPorts, ActorContextProps, ActorReference } from "./actor-context.js";
export {
  ActorContextError,
  AuthorizationError,
  PermissionManagementError,
  RoleManagementError,
} from "./errors.js";
export { Authorization } from "./authorization.js";
export { AssignRole } from "./assign-role.js";
export type { AssignRoleInput, AssignRoleResult } from "./assign-role.js";
export { CreateRole } from "./create-role.js";
export type { CreateRoleInput, CreateRoleResult } from "./create-role.js";
export { DeleteRole } from "./delete-role.js";
export type { DeleteRoleInput, DeleteRoleResult } from "./delete-role.js";
export { DisablePermission } from "./disable-permission.js";
export type { DisablePermissionInput, DisablePermissionResult } from "./disable-permission.js";
export { EnablePermission } from "./enable-permission.js";
export type { EnablePermissionInput, EnablePermissionResult } from "./enable-permission.js";
export { GetEffectivePermissions } from "./get-effective-permissions.js";
export type {
  EffectivePermissionsResult,
  GetEffectivePermissionsInput,
} from "./get-effective-permissions.js";
export { PermissionContext } from "./permission-context.js";
export type { PermissionContextProps } from "./permission-context.js";
export { PlanPermissionSync } from "./plan-permission-sync.js";
export type {
  CompanyPermissionRepository,
  EffectivePermissionReader,
  EffectivePermissionsProjection,
  PermissionRepository,
  PermissionUnitOfWork,
  RolePermissionReader,
  RoleRepository,
} from "./ports.js";
export { RevokeRole } from "./revoke-role.js";
export type { RevokeRoleInput, RevokeRoleResult } from "./revoke-role.js";
export type {
  PermissionInsertion,
  PermissionReassignment,
  PermissionStatus,
  PermissionSyncPlan,
  PermissionUpdate,
  StoredPermissionRow,
} from "./sync-plan.js";
export { SyncPermissions } from "./sync-permissions.js";
export { UpdateRolePermissions } from "./update-role-permissions.js";
export type {
  UpdateRolePermissionsInput,
  UpdateRolePermissionsResult,
} from "./update-role-permissions.js";
