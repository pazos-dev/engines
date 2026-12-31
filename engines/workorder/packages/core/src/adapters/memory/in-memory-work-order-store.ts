import { CompanyScope } from "../../domain/index.js";
import type {
  Clock,
  IdGenerator,
  WorkOrderTransaction,
  WorkOrderUnitOfWork,
} from "../../application/index.js";
import { createMemoryAuthorizationRepository } from "./memory-authorization-repository.js";
import { createMemoryIdempotencyStore } from "./memory-idempotency.js";
import {
  createMemoryHistoryRepository,
  createMemoryIntakeRepository,
  createMemoryNumberSequence,
  createMemoryOrderRepository,
} from "./memory-repositories.js";
import { createMemoryNoteRepository } from "./memory-note-repository.js";
import { cloneCompanyState, emptyCompanyState } from "./memory-state.js";

export interface MemoryWorkOrderStoreOptions {
  /** Obligatorio: el motor no tiene reloj propio (S30). */
  readonly clock: Clock;
  readonly idGenerator?: IdGenerator | undefined;
}

export interface MemoryWorkOrderStore {
  readonly unitOfWork: WorkOrderUnitOfWork;
}

/** Adaptador en memoria: transacciones serializadas sobre un borrador del estado de la empresa. */
export function createMemoryWorkOrderStore(
  options: MemoryWorkOrderStoreOptions,
): MemoryWorkOrderStore {
  const { clock } = options;
  let ids = 0;
  const idGenerator = options.idGenerator ?? { newId: () => `memory-${(ids += 1)}` };
  let claims = 0;
  const companies = new Map<string, ReturnType<typeof emptyCompanyState>>();
  let queue: Promise<unknown> = Promise.resolve();

  function run<T>(scope: CompanyScope, work: (tx: WorkOrderTransaction) => Promise<T>): Promise<T> {
    const result = queue.then(async () => {
      const { companyId } = CompanyScope.from(scope);
      const draft = cloneCompanyState(companies.get(companyId) ?? emptyCompanyState());
      const value = await work({
        orders: createMemoryOrderRepository(draft),
        intakes: createMemoryIntakeRepository(draft),
        notes: createMemoryNoteRepository(draft),
        authorizations: createMemoryAuthorizationRepository(draft),
        numbers: createMemoryNumberSequence(draft),
        history: createMemoryHistoryRepository(draft),
        idempotency: createMemoryIdempotencyStore(
          draft.idempotency,
          () => `memory-claim-${(claims += 1)}`,
        ),
        clock,
        idGenerator,
      });
      companies.set(companyId, draft);
      return value;
    });
    queue = result.catch(() => undefined);
    return result;
  }

  return { unitOfWork: { run, runRead: run } };
}
