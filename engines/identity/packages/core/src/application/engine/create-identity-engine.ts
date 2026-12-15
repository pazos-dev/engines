import { DEFAULT_LOCKOUT_POLICY, type LockoutPolicy } from "../../domain/credential/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { DEFAULT_SESSION_POLICY, type SessionPolicy } from "../../domain/session/index.js";
import { AcceptInvitation } from "../invitation/accept-invitation.js";
import type {
  AcceptInvitationInput,
  AcceptInvitationResult,
} from "../invitation/accept-invitation.js";
import { InviteMember } from "../invitation/invite-member.js";
import type { InviteMemberInput, InviteMemberResult } from "../invitation/invite-member.js";
import { ResendInvitation } from "../invitation/resend-invitation.js";
import type {
  ResendInvitationInput,
  ResendInvitationResult,
} from "../invitation/resend-invitation.js";
import { RevokeInvitation } from "../invitation/revoke-invitation.js";
import type {
  RevokeInvitationInput,
  RevokeInvitationResult,
} from "../invitation/revoke-invitation.js";
import type { InvitationRepository } from "../invitation/ports.js";
import { AssignRole } from "../authorization/assign-role.js";
import type { AssignRoleInput, AssignRoleResult } from "../authorization/assign-role.js";
import { CreateRole } from "../authorization/create-role.js";
import type { CreateRoleInput, CreateRoleResult } from "../authorization/create-role.js";
import { DeleteRole } from "../authorization/delete-role.js";
import type { DeleteRoleInput, DeleteRoleResult } from "../authorization/delete-role.js";
import { DisablePermission } from "../authorization/disable-permission.js";
import type {
  DisablePermissionInput,
  DisablePermissionResult,
} from "../authorization/disable-permission.js";
import { EnablePermission } from "../authorization/enable-permission.js";
import type {
  EnablePermissionInput,
  EnablePermissionResult,
} from "../authorization/enable-permission.js";
import { GetEffectivePermissions } from "../authorization/get-effective-permissions.js";
import type {
  EffectivePermissionsResult,
  GetEffectivePermissionsInput,
} from "../authorization/get-effective-permissions.js";
import type {
  CompanyPermissionRepository,
  EffectivePermissionReader,
  PermissionRepository,
  PermissionUnitOfWork,
  RoleRepository,
} from "../authorization/ports.js";
import { RevokeRole } from "../authorization/revoke-role.js";
import type { RevokeRoleInput, RevokeRoleResult } from "../authorization/revoke-role.js";
import { SyncPermissions } from "../authorization/sync-permissions.js";
import type { PermissionSyncPlan } from "../authorization/sync-plan.js";
import { UpdateRolePermissions } from "../authorization/update-role-permissions.js";
import type {
  UpdateRolePermissionsInput,
  UpdateRolePermissionsResult,
} from "../authorization/update-role-permissions.js";
import { AddMember } from "../company/add-member.js";
import type { AddMemberInput, AddMemberResult } from "../company/add-member.js";
import { ArchiveCompany } from "../company/archive-company.js";
import type { ArchiveCompanyInput } from "../company/archive-company.js";
import { ChangeActiveCompany } from "../company/change-active-company.js";
import type {
  ActiveCompanyChangeResult,
  ChangeActiveCompanyInput,
} from "../company/change-active-company.js";
import type { CompanyTransitionResult } from "../company/company-transition.js";
import { CreateCompany } from "../company/create-company.js";
import { ReactivateCompany } from "../company/reactivate-company.js";
import type { ReactivateCompanyInput } from "../company/reactivate-company.js";
import { ReactivateMember } from "../company/reactivate-member.js";
import type {
  ReactivateMemberInput,
  ReactivateMemberResult,
} from "../company/reactivate-member.js";
import type { CreateCompanyInput, CreateCompanyResult } from "../company/create-company.js";
import { LeaveCompany } from "../company/leave-company.js";
import type { LeaveCompanyInput, LeaveCompanyResult } from "../company/leave-company.js";
import type {
  CompanyOwnerRoleReader,
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipExistenceReader,
  MembershipRepository,
  PendingInvitationReader,
  SeatLimitReader,
  SeatUsageQueries,
} from "../company/ports.js";
import { RemoveMember } from "../company/remove-member.js";
import type { RemoveMemberInput, RemoveMemberResult } from "../company/remove-member.js";
import { SuspendCompany } from "../company/suspend-company.js";
import type { SuspendCompanyInput } from "../company/suspend-company.js";
import { SuspendMember } from "../company/suspend-member.js";
import type { SuspendMemberInput, SuspendMemberResult } from "../company/suspend-member.js";
import { TransferOwnership } from "../company/transfer-ownership.js";
import type {
  TransferOwnershipInput,
  TransferOwnershipResult,
} from "../company/transfer-ownership.js";
import { ChangePassword } from "../identity/change-password.js";
import type { ChangePasswordInput, PasswordChangeResult } from "../identity/change-password.js";
import { DeleteUser } from "../identity/delete-user.js";
import type { DeleteUserInput, DeleteUserResult } from "../identity/delete-user.js";
import { Login } from "../identity/login.js";
import type { LoginInput, LoginResult } from "../identity/login.js";
import type {
  CredentialRepository,
  IdentityChallengeRepository,
  MembershipReader,
  UserRepository,
  UserUnitOfWork,
} from "../identity/ports.js";
import { ReactivateUser } from "../identity/reactivate-user.js";
import type { ReactivateUserInput, ReactivateUserResult } from "../identity/reactivate-user.js";
import { Register } from "../identity/register.js";
import type { RegisterInput, RegistrationResult } from "../identity/register.js";
import { RequestPasswordReset } from "../identity/request-password-reset.js";
import type {
  PasswordResetRequestResult,
  RequestPasswordResetInput,
} from "../identity/request-password-reset.js";
import { ResetPassword } from "../identity/reset-password.js";
import type { ResetPasswordInput, ResetPasswordResult } from "../identity/reset-password.js";
import { SuspendUser } from "../identity/suspend-user.js";
import type { SuspendUserInput, SuspendUserResult } from "../identity/suspend-user.js";
import { VerifyEmail } from "../identity/verify-email.js";
import type { VerifyEmailInput, VerifyEmailResult } from "../identity/verify-email.js";
import type { IdempotencyStore } from "../idempotency/index.js";
import { PruneSecurityAudit } from "../maintenance/prune-security-audit.js";
import { PurgeConsumedChallenges } from "../maintenance/purge-consumed-challenges.js";
import { PurgeDeletedAccountSecrets } from "../maintenance/purge-deleted-account-secrets.js";
import { PurgeEndedSessions } from "../maintenance/purge-ended-sessions.js";
import { PurgeExpiredIdempotencyKeys } from "../maintenance/purge-expired-idempotency-keys.js";
import { PurgeExpiredInvitations } from "../maintenance/purge-expired-invitations.js";
import type { MaintenanceConfig, MaintenanceSummary } from "../maintenance/config.js";
import type { MaintenanceStore } from "../maintenance/ports.js";
import { ListSessions } from "../session/list-sessions.js";
import type { ListSessionsInput, ListSessionsResult } from "../session/list-sessions.js";
import { Logout } from "../session/logout.js";
import type { LogoutInput, LogoutResult } from "../session/logout.js";
import type { SessionRepository } from "../session/ports.js";
import { Refresh } from "../session/refresh.js";
import type { RefreshInput, RefreshResult } from "../session/refresh.js";
import { RequestScope } from "../session/request-scope.js";
import { RevokeAllSessions } from "../session/revoke-all-sessions.js";
import type {
  RevokeAllSessionsInput,
  RevokeAllSessionsResult,
} from "../session/revoke-all-sessions.js";
import { RevokeSession } from "../session/revoke-session.js";
import type { RevokeSessionInput, RevokeSessionOutcome } from "../session/revoke-session.js";
import { ValidateCompanyContext } from "../session/validate-company-context.js";
import type {
  CompanyContextResult,
  ValidateCompanyContextInput,
} from "../session/validate-company-context.js";
import { ValidateSession } from "../session/validate-session.js";
import type { SessionValidationResult, ValidateSessionInput } from "../session/validate-session.js";
import { RenameCompany } from "../settings/rename-company.js";
import type { RenameCompanyInput, RenameCompanyResult } from "../settings/rename-company.js";
import { UpdateCompanySettings } from "../settings/update-company-settings.js";
import type {
  UpdateCompanySettingsInput,
  UpdateCompanySettingsResult,
} from "../settings/update-company-settings.js";
import { UpdateUserSettings } from "../settings/update-user-settings.js";
import type {
  UpdateUserSettingsInput,
  UpdateUserSettingsResult,
} from "../settings/update-user-settings.js";
import type {
  AuditWriter,
  Clock,
  IdGenerator,
  PasswordHasher,
  TokenGenerator,
} from "../shared/index.js";

/** Lo que el host configura una vez al construir el motor (S19/A12). */
export interface IdentityEngineConfig {
  /** El catalogo completo de permisos: identidad y los modulos que el host registre (D28). */
  readonly catalog: PermissionCatalog;
  /** Politica de fuerza bruta de D34/A5; ausente usa `DEFAULT_LOCKOUT_POLICY`. */
  readonly lockoutPolicy?: LockoutPolicy | undefined;
  /** Politica de sesiones vivas concurrentes de S22/A16; ausente usa `DEFAULT_SESSION_POLICY`. */
  readonly sessionPolicy?: SessionPolicy | undefined;
}

/** Los puertos que el host compone e inyecta una sola vez (S19/A12). */
export interface IdentityEnginePorts {
  readonly companies: CompanyRepository;
  readonly users: UserRepository;
  readonly credentials: CredentialRepository;
  readonly sessions: SessionRepository;
  readonly memberships: MembershipRepository & MembershipReader;
  readonly roles: RoleRepository;
  readonly permissions: PermissionRepository;
  readonly companyPermissions: CompanyPermissionRepository;
  readonly invitations: InvitationRepository;
  readonly challenges: IdentityChallengeRepository;
  readonly companyUnitOfWork: CompanyUnitOfWork;
  readonly userUnitOfWork: UserUnitOfWork;
  readonly permissionUnitOfWork: PermissionUnitOfWork;
  readonly seats: SeatLimitReader;
  readonly seatUsage: SeatUsageQueries;
  readonly membershipExistence: MembershipExistenceReader;
  readonly pendingInvitations: PendingInvitationReader;
  readonly owners: CompanyOwnerRoleReader;
  readonly maintenance: MaintenanceStore;
  readonly hasher: PasswordHasher;
  readonly tokens: TokenGenerator;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly audit?: AuditWriter | undefined;
  readonly idempotency?: IdempotencyStore | undefined;
  /** Lector agregado opcional de S12/T15; si falta se usan los tres puertos legacy. */
  readonly effectivePermissions?: EffectivePermissionReader | undefined;
}

/** Configuracion de un barrido de mantenimiento sin el reloj, que lo aporta el motor. */
export type MaintenanceRunConfig = Omit<MaintenanceConfig, "clock">;

/** La instancia reutilizable del motor: un metodo enlazado por caso de uso publico (S19/A12). */
export interface IdentityEngine {
  register(input: RegisterInput): Promise<RegistrationResult>;
  login(input: LoginInput): Promise<LoginResult>;
  requestPasswordReset(input: RequestPasswordResetInput): Promise<PasswordResetRequestResult>;
  resetPassword(input: ResetPasswordInput): Promise<ResetPasswordResult>;
  changePassword(input: ChangePasswordInput): Promise<PasswordChangeResult>;
  verifyEmail(input: VerifyEmailInput): Promise<VerifyEmailResult>;
  suspendUser(input: SuspendUserInput): Promise<SuspendUserResult>;
  reactivateUser(input: ReactivateUserInput): Promise<ReactivateUserResult>;
  deleteUser(input: DeleteUserInput): Promise<DeleteUserResult>;
  validateSession(input: ValidateSessionInput): Promise<SessionValidationResult>;
  validateCompanyContext(input: ValidateCompanyContextInput): Promise<CompanyContextResult>;
  listSessions(input: ListSessionsInput): Promise<ListSessionsResult>;
  logout(input: LogoutInput): Promise<LogoutResult>;
  refresh(input: RefreshInput): Promise<RefreshResult>;
  revokeSession(input: RevokeSessionInput): Promise<RevokeSessionOutcome>;
  revokeAllSessions(input: RevokeAllSessionsInput): Promise<RevokeAllSessionsResult>;
  createCompany(input: CreateCompanyInput): Promise<CreateCompanyResult>;
  addMember(input: AddMemberInput): Promise<AddMemberResult>;
  suspendMember(input: SuspendMemberInput): Promise<SuspendMemberResult>;
  reactivateMember(input: ReactivateMemberInput): Promise<ReactivateMemberResult>;
  removeMember(input: RemoveMemberInput): Promise<RemoveMemberResult>;
  leaveCompany(input: LeaveCompanyInput): Promise<LeaveCompanyResult>;
  suspendCompany(input: SuspendCompanyInput): Promise<CompanyTransitionResult>;
  reactivateCompany(input: ReactivateCompanyInput): Promise<CompanyTransitionResult>;
  archiveCompany(input: ArchiveCompanyInput): Promise<CompanyTransitionResult>;
  transferOwnership(input: TransferOwnershipInput): Promise<TransferOwnershipResult>;
  changeActiveCompany(input: ChangeActiveCompanyInput): Promise<ActiveCompanyChangeResult>;
  inviteMember(input: InviteMemberInput): Promise<InviteMemberResult>;
  acceptInvitation(input: AcceptInvitationInput): Promise<AcceptInvitationResult>;
  resendInvitation(input: ResendInvitationInput): Promise<ResendInvitationResult>;
  revokeInvitation(input: RevokeInvitationInput): Promise<RevokeInvitationResult>;
  getEffectivePermissions(input: GetEffectivePermissionsInput): Promise<EffectivePermissionsResult>;
  assignRole(input: AssignRoleInput): Promise<AssignRoleResult>;
  revokeRole(input: RevokeRoleInput): Promise<RevokeRoleResult>;
  createRole(input: CreateRoleInput): Promise<CreateRoleResult>;
  updateRolePermissions(input: UpdateRolePermissionsInput): Promise<UpdateRolePermissionsResult>;
  deleteRole(input: DeleteRoleInput): Promise<DeleteRoleResult>;
  enablePermission(input: EnablePermissionInput): Promise<EnablePermissionResult>;
  disablePermission(input: DisablePermissionInput): Promise<DisablePermissionResult>;
  syncPermissions(): Promise<PermissionSyncPlan>;
  renameCompany(input: RenameCompanyInput): Promise<RenameCompanyResult>;
  updateCompanySettings(input: UpdateCompanySettingsInput): Promise<UpdateCompanySettingsResult>;
  updateUserSettings(input: UpdateUserSettingsInput): Promise<UpdateUserSettingsResult>;
  purgeEndedSessions(input: MaintenanceRunConfig): Promise<MaintenanceSummary>;
  purgeExpiredInvitations(input: MaintenanceRunConfig): Promise<MaintenanceSummary>;
  purgeConsumedChallenges(input: MaintenanceRunConfig): Promise<MaintenanceSummary>;
  purgeExpiredIdempotencyKeys(input: MaintenanceRunConfig): Promise<MaintenanceSummary>;
  pruneSecurityAudit(input: MaintenanceRunConfig): Promise<MaintenanceSummary>;
  purgeDeletedAccountSecrets(input: MaintenanceRunConfig): Promise<MaintenanceSummary>;
  createRequestScope(): RequestScope;
}

export interface CreateIdentityEngineOptions {
  readonly ports: IdentityEnginePorts;
  readonly config: IdentityEngineConfig;
}

/**
 * Construye una instancia reutilizable del motor (S19/A12).
 *
 * No hay contenedor de dependencias, service locator ni estado de modulo: cada instancia cierra sobre
 * los puertos y la configuracion que el host le entrega, y los metodos llaman a los casos de uso
 * estaticos con esos argumentos. Dos instancias sobre puertos distintos no comparten nada.
 */
export function createIdentityEngine(options: CreateIdentityEngineOptions): IdentityEngine {
  const { ports, config } = options;
  const { catalog } = config;
  const lockoutPolicy = config.lockoutPolicy ?? DEFAULT_LOCKOUT_POLICY;
  const sessionPolicy = config.sessionPolicy ?? DEFAULT_SESSION_POLICY;
  const maintenanceConfig = (input: MaintenanceRunConfig): MaintenanceConfig => ({
    ...input,
    clock: ports.clock,
  });

  const engine: IdentityEngine = {
    register: (input) =>
      Register.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.credentials,
        ports.challenges,
        ports.hasher,
        ports.ids,
        ports.tokens,
        ports.clock,
        input,
      ),
    login: (input) =>
      Login.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.credentials,
        ports.memberships,
        ports.companies,
        ports.sessions,
        ports.hasher,
        ports.tokens,
        ports.ids,
        ports.clock,
        input,
        lockoutPolicy,
        ports.audit,
        sessionPolicy,
      ),
    requestPasswordReset: (input) =>
      RequestPasswordReset.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.challenges,
        ports.tokens,
        ports.clock,
        input,
        ports.audit,
      ),
    resetPassword: (input) =>
      ResetPassword.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.credentials,
        ports.challenges,
        ports.sessions,
        ports.hasher,
        ports.tokens,
        ports.clock,
        input,
        ports.audit,
      ),
    changePassword: (input) =>
      ChangePassword.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.credentials,
        ports.sessions,
        ports.hasher,
        ports.clock,
        input,
        ports.audit,
        lockoutPolicy,
      ),
    verifyEmail: (input) =>
      VerifyEmail.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.challenges,
        ports.tokens,
        ports.clock,
        input,
      ),
    suspendUser: (input) =>
      SuspendUser.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.memberships,
        ports.owners,
        ports.sessions,
        ports.clock,
        input,
        ports.audit,
      ),
    reactivateUser: (input) =>
      ReactivateUser.execute(ports.userUnitOfWork, ports.users, ports.clock, input, ports.audit),
    deleteUser: (input) =>
      DeleteUser.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.memberships,
        ports.owners,
        ports.sessions,
        ports.clock,
        input,
        ports.audit,
      ),
    validateSession: (input) =>
      ValidateSession.execute(ports.sessions, ports.users, ports.tokens, ports.clock, input),
    validateCompanyContext: (input) => {
      if (ports.effectivePermissions !== undefined) {
        return ValidateCompanyContext.executeWithReader(
          ports.sessions,
          ports.users,
          ports.companies,
          ports.effectivePermissions,
          catalog,
          ports.tokens,
          ports.clock,
          input,
        );
      }

      return ValidateCompanyContext.execute(
        ports.sessions,
        ports.users,
        ports.companies,
        ports.memberships,
        ports.roles,
        ports.companyPermissions,
        catalog,
        ports.tokens,
        ports.clock,
        input,
      );
    },
    listSessions: (input) => ListSessions.execute(ports.sessions, ports.clock, input),
    logout: (input) =>
      Logout.execute(
        ports.sessions,
        ports.tokens,
        ports.clock,
        input,
        ports.audit,
        ports.userUnitOfWork,
      ),
    refresh: (input) =>
      Refresh.execute(ports.sessions, ports.users, ports.tokens, ports.clock, input),
    revokeSession: (input) =>
      RevokeSession.execute(
        ports.sessions,
        ports.clock,
        input,
        ports.audit,
        ports.idempotency === undefined
          ? undefined
          : { store: ports.idempotency, unitOfWork: ports.companyUnitOfWork },
        ports.userUnitOfWork,
      ),
    revokeAllSessions: (input) =>
      RevokeAllSessions.execute(
        ports.sessions,
        ports.clock,
        input,
        ports.audit,
        ports.userUnitOfWork,
      ),
    createCompany: (input) =>
      CreateCompany.execute(
        ports.companies,
        ports.memberships,
        ports.roles,
        ports.users,
        ports.companyUnitOfWork,
        ports.ids,
        ports.clock,
        input,
        ports.seats,
        ports.audit,
        ports.idempotency,
      ),
    addMember: (input) =>
      AddMember.execute(
        ports.memberships,
        ports.membershipExistence,
        ports.roles,
        ports.seats,
        ports.seatUsage,
        ports.pendingInvitations,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.ids,
        ports.clock,
        input,
        ports.audit,
      ),
    suspendMember: (input) =>
      SuspendMember.execute(
        ports.memberships,
        ports.sessions,
        ports.companies,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
        ports.users,
      ),
    reactivateMember: (input) =>
      ReactivateMember.execute(
        ports.memberships,
        ports.companies,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
        ports.users,
      ),
    removeMember: (input) =>
      RemoveMember.execute(
        ports.memberships,
        ports.sessions,
        ports.companies,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
        ports.users,
      ),
    leaveCompany: (input) =>
      LeaveCompany.execute(
        ports.memberships,
        ports.sessions,
        ports.companies,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
        ports.users,
      ),
    suspendCompany: (input) =>
      SuspendCompany.execute(
        ports.companies,
        ports.sessions,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    reactivateCompany: (input) =>
      ReactivateCompany.execute(
        ports.companies,
        ports.memberships,
        ports.users,
        ports.roles,
        ports.companyPermissions,
        catalog,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
        ports.owners,
      ),
    archiveCompany: (input) =>
      ArchiveCompany.execute(
        ports.companies,
        ports.sessions,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    transferOwnership: (input) =>
      TransferOwnership.execute(
        ports.memberships,
        ports.companies,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
        ports.idempotency,
        ports.users,
      ),
    changeActiveCompany: (input) =>
      ChangeActiveCompany.execute(
        ports.companies,
        ports.memberships,
        ports.sessions,
        ports.users,
        ports.companyUnitOfWork,
        ports.tokens,
        ports.clock,
        input,
        ports.audit,
      ),
    inviteMember: (input) =>
      InviteMember.execute(
        ports.memberships,
        ports.roles,
        ports.seats,
        ports.seatUsage,
        ports.pendingInvitations,
        ports.invitations,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.tokens,
        ports.ids,
        ports.clock,
        input,
        ports.audit,
        ports.idempotency,
      ),
    acceptInvitation: (input) =>
      AcceptInvitation.execute(
        ports.users,
        ports.memberships,
        ports.membershipExistence,
        ports.roles,
        ports.owners,
        ports.companies,
        ports.invitations,
        ports.challenges,
        ports.companyPermissions,
        catalog,
        ports.companyUnitOfWork,
        ports.tokens,
        ports.ids,
        ports.clock,
        input,
        ports.audit,
        ports.idempotency,
      ),
    resendInvitation: (input) =>
      ResendInvitation.execute(
        ports.memberships,
        ports.roles,
        ports.invitations,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.tokens,
        ports.ids,
        ports.clock,
        input,
        ports.audit,
      ),
    revokeInvitation: (input) =>
      RevokeInvitation.execute(
        ports.memberships,
        ports.roles,
        ports.invitations,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    getEffectivePermissions: (input) => {
      if (ports.effectivePermissions !== undefined) {
        return GetEffectivePermissions.executeWithReader(
          ports.effectivePermissions,
          catalog,
          input,
        );
      }

      return GetEffectivePermissions.execute(
        ports.memberships,
        ports.roles,
        ports.companyPermissions,
        catalog,
        input,
      );
    },
    assignRole: (input) =>
      AssignRole.execute(
        ports.roles,
        ports.memberships,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    revokeRole: (input) =>
      RevokeRole.execute(
        ports.roles,
        ports.memberships,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    createRole: (input) =>
      CreateRole.execute(
        ports.roles,
        ports.memberships,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.ids,
        ports.clock,
        input,
        ports.audit,
      ),
    updateRolePermissions: (input) =>
      UpdateRolePermissions.execute(
        ports.roles,
        ports.memberships,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    deleteRole: (input) =>
      DeleteRole.execute(
        ports.roles,
        ports.memberships,
        ports.companyPermissions,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    enablePermission: (input) =>
      EnablePermission.execute(
        ports.companyPermissions,
        ports.memberships,
        ports.roles,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    disablePermission: (input) =>
      DisablePermission.execute(
        ports.companyPermissions,
        ports.memberships,
        ports.roles,
        catalog,
        ports.companies,
        ports.users,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    syncPermissions: () =>
      SyncPermissions.execute(catalog, ports.permissions, ports.permissionUnitOfWork),
    renameCompany: (input) =>
      RenameCompany.execute(
        ports.companies,
        ports.memberships,
        ports.users,
        ports.roles,
        ports.companyPermissions,
        catalog,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    updateCompanySettings: (input) =>
      UpdateCompanySettings.execute(
        ports.companies,
        ports.memberships,
        ports.users,
        ports.roles,
        ports.companyPermissions,
        catalog,
        ports.companyUnitOfWork,
        ports.clock,
        input,
        ports.audit,
      ),
    updateUserSettings: (input) =>
      UpdateUserSettings.execute(
        ports.userUnitOfWork,
        ports.users,
        ports.clock,
        input,
        ports.audit,
      ),
    purgeEndedSessions: (input) =>
      PurgeEndedSessions.execute(ports.maintenance, maintenanceConfig(input)),
    purgeExpiredInvitations: (input) =>
      PurgeExpiredInvitations.execute(ports.maintenance, maintenanceConfig(input)),
    purgeConsumedChallenges: (input) =>
      PurgeConsumedChallenges.execute(ports.maintenance, maintenanceConfig(input)),
    purgeExpiredIdempotencyKeys: (input) =>
      PurgeExpiredIdempotencyKeys.execute(ports.maintenance, maintenanceConfig(input)),
    pruneSecurityAudit: (input) =>
      PruneSecurityAudit.execute(ports.maintenance, maintenanceConfig(input)),
    purgeDeletedAccountSecrets: (input) =>
      PurgeDeletedAccountSecrets.execute(ports.maintenance, maintenanceConfig(input)),
    createRequestScope: () =>
      RequestScope.create(
        ports.effectivePermissions === undefined
          ? {
              sessions: ports.sessions,
              users: ports.users,
              companies: ports.companies,
              catalog,
              tokens: ports.tokens,
              clock: ports.clock,
              memberships: ports.memberships,
              roles: ports.roles,
              companyPermissions: ports.companyPermissions,
            }
          : {
              sessions: ports.sessions,
              users: ports.users,
              companies: ports.companies,
              catalog,
              tokens: ports.tokens,
              clock: ports.clock,
              effectivePermissions: ports.effectivePermissions,
            },
      ),
  };

  return Object.freeze(engine);
}
