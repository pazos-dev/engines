import type {
  AuthorizationRepository,
  ExecutionRepository,
  MaterialFactRepository,
  OutboxStore,
} from "@pazos-dev/workorder-core";

import { WorkOrderPostgresError } from "../errors.js";

/** Puertos de T9.8: toda llamada rechaza con error, nunca simula que guardo o que no hay nada. */
export function unavailablePorts(): {
  readonly authorizations: AuthorizationRepository;
  readonly executions: ExecutionRepository;
  readonly materialFacts: MaterialFactRepository;
  readonly outbox: OutboxStore;
} {
  const fail = (port: string) => async (): Promise<never> => {
    throw WorkOrderPostgresError.notPersisted(port);
  };
  const facts = (port: string) => ({
    insert: fail(port),
    findById: fail(port),
    listByOrder: fail(port),
  });
  return {
    authorizations: {
      insert: fail("authorizations"),
      listByOrder: fail("authorizations"),
    },
    executions: facts("executions"),
    materialFacts: facts("material facts"),
    outbox: { enqueue: fail("outbox messages") },
  };
}
