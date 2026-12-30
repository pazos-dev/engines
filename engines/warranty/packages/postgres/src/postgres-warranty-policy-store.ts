import {
  CompanyScope,
  PolicyApplicationError,
  type AssignmentRepository,
  type ClaimRepository,
  type GrantLifecycleRepository,
  type IdempotencyStore,
  type OutboxStore,
  type WarrantyFactStore,
  type WarrantyReadModel,
  type WarrantyGrantRepository,
  type WarrantyGrantStore,
  type WarrantyInboxMessageStore,
  type WarrantyPolicyRepository,
  type WarrantyPolicySnapshotRepository,
  type WarrantyPolicyStore,
} from "@pazos-dev/warranty-core/internal";
import type { Pool } from "pg";

import { WarrantyPostgresError } from "./errors.js";
import { createWarrantyClaimRepository } from "./claim-repositories.js";
import { createGrantLifecycleRepository } from "./grant-lifecycle-repository.js";
import { createWarrantyGrantRepositories } from "./grant-repositories.js";
import { createPgIdempotencyStore } from "./pg-idempotency-store.js";
import { PgOutboxStore } from "./outbox/index.js";
import { createPgInboxMessageStore } from "./pg-inbox-message-store.js";
import { PgSession } from "./pg-session.js";
import { PgUnitOfWork } from "./pg-unit-of-work.js";
import { createWarrantyPolicyRepositories } from "./repositories.js";
import { createPgWarrantyReadModel } from "./read-models.js";

/**
 * Almacen Postgres de politicas, asignaciones y snapshots para el ambito de una empresa.
 *
 * El pool se comparte, pero el adaptador se construye con el `CompanyScope` de la operacion: cada
 * unidad de trabajo abre una transaccion y fija `app.company_id` de forma transaccion-local, asi
 * RLS acota lectura y escritura y la conexion vuelve al pool sin contexto (docs/multiempresa.md).
 */
export class PostgresWarrantyPolicyStore
  implements WarrantyPolicyStore, WarrantyGrantStore, WarrantyFactStore
{
  readonly scope: CompanyScope;
  readonly policies: WarrantyPolicyRepository;
  readonly assignments: AssignmentRepository;
  readonly snapshots: WarrantyPolicySnapshotRepository;
  readonly grants: WarrantyGrantRepository;
  readonly claims: ClaimRepository;
  readonly lifecycle: GrantLifecycleRepository;
  readonly idempotency: IdempotencyStore;
  readonly inbox: WarrantyInboxMessageStore;
  readonly outbox: OutboxStore;
  readonly readModels: WarrantyReadModel;
  readonly #session: PgSession;
  readonly #unitOfWork: PgUnitOfWork;

  constructor(pool: Pool, scope: CompanyScope) {
    this.scope = requireScope(scope);
    this.#session = new PgSession(pool, this.scope);
    this.#unitOfWork = new PgUnitOfWork(this.#session);
    const repositories = createWarrantyPolicyRepositories(this.#session, this.scope.companyId);
    this.policies = repositories.policies;
    this.assignments = repositories.assignments;
    this.snapshots = repositories.snapshots;
    this.grants = createWarrantyGrantRepositories(this.#session, this.scope.companyId).grants;
    this.claims = createWarrantyClaimRepository(this.#session, this.scope.companyId);
    this.lifecycle = createGrantLifecycleRepository(this.#session, this.scope.companyId);
    this.idempotency = createPgIdempotencyStore(this.#session, this.scope.companyId);
    this.inbox = createPgInboxMessageStore(this.#session, this.scope.companyId);
    this.outbox = new PgOutboxStore(this.#session, this.scope.companyId);
    this.readModels = createPgWarrantyReadModel(this.#session, this.scope.companyId);
  }

  async run<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    const requested = CompanyScope.from(scope);
    if (!requested.equals(this.scope)) {
      throw PolicyApplicationError.scopeMismatch();
    }
    if (typeof work !== "function") {
      throw PolicyApplicationError.invalidCommand("unit of work requires a function");
    }
    return this.#unitOfWork.run(this.scope, work);
  }

  async withReadSnapshot<T>(work: () => Promise<T>): Promise<T> {
    if (typeof work !== "function") {
      throw PolicyApplicationError.invalidCommand("read snapshot requires a function");
    }
    return this.#session.readSnapshot(work);
  }
}

function requireScope(scope: unknown): CompanyScope {
  try {
    return CompanyScope.from(scope);
  } catch (error) {
    throw WarrantyPostgresError.invalidScope(
      "company scope must be a valid CompanyScope with a non-empty companyId",
      { cause: error },
    );
  }
}
