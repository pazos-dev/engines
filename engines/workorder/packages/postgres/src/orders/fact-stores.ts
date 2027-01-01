/** Autorizaciones, ejecuciones y hechos materiales: solo se agregan y se leen en orden de registro. */
import { Authorization, Execution, MaterialFact } from "@pazos-dev/workorder-core";
import type {
  AuthorizationDecision,
  AuthorizationRepository,
  AuthorizationSource,
  AuthorizedLineDto,
  ExecutionId,
  ExecutionRepository,
  MaterialFactId,
  MaterialFactKind,
  MaterialFactRepository,
  OrderId,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeInstant, epochMs } from "./values.js";

const instant = (value: string) => new Date(Number(value));

/**
 * El id es la identidad de negocio: dos registros simultaneos del mismo hecho se serializan aca, asi
 * el segundo lee el guardado y repite su resultado en vez de chocar contra la clave (R4, R6).
 */
async function lockFact(session: PgSession, kind: string, id: string): Promise<void> {
  const { companyId } = session.requireScope();
  await session.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
    JSON.stringify(["workorder", companyId, kind, id]),
  ]);
}

interface AuthorizationRow {
  readonly id: string;
  readonly order_id: string;
  readonly source: AuthorizationSource;
  readonly decision: AuthorizationDecision;
  readonly lines: readonly AuthorizedLineDto[];
  readonly actor_id: string;
  readonly decided_by: string;
  readonly channel: string;
  readonly quote_ref: string | null;
  readonly reason: string | null;
  readonly at_ms: string;
}

function toAuthorization(row: AuthorizationRow): Authorization {
  const content = {
    id: row.id,
    orderId: row.order_id,
    lines: row.lines,
    actorId: row.actor_id,
    at: instant(row.at_ms),
  };
  if (row.source === "internal") return Authorization.internal(content);
  return Authorization.decide({
    ...content,
    decision: row.decision,
    decidedBy: row.decided_by,
    channel: row.channel,
    ...(row.quote_ref === null ? {} : { quoteRef: row.quote_ref }),
    ...(row.reason === null ? {} : { reason: row.reason }),
  });
}

export class PgAuthorizationRepository implements AuthorizationRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(authorization: Authorization): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.authorizations
         (company_id, id, order_id, source, decision, lines, actor_id, decided_by, channel,
          quote_ref, reason, at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (company_id, id) do nothing`,
      [
        companyId,
        authorization.id.value,
        authorization.orderId.value,
        authorization.source,
        authorization.decision,
        JSON.stringify(
          authorization.lines.map(({ lineId, revision }) => ({ lineId: lineId.value, revision })),
        ),
        authorization.actorId,
        authorization.decidedBy ?? null,
        authorization.channel ?? null,
        authorization.quoteRef ?? null,
        authorization.reason ?? null,
        encodeInstant(authorization.at),
      ],
    );
    return inserted.rowCount === 1;
  }

  async listByOrder(orderId: OrderId): Promise<readonly Authorization[]> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<AuthorizationRow>(
      `select id, order_id, source, decision, lines, actor_id, decided_by, channel, quote_ref,
              reason, ${epochMs("at")} as at_ms
         from workorder.authorizations
        where company_id = $1 and order_id = $2
        order by seq`,
      [companyId, orderId.value],
    );
    return rows.map(toAuthorization);
  }
}

interface ExecutionRow {
  readonly id: string;
  readonly order_id: string;
  readonly line_id: string;
  readonly quantity: string;
  readonly effective_ms: string;
  readonly actor_id: string;
  readonly recorded_ms: string;
  readonly line_revision: number;
  readonly authorization_id: string;
}

const toExecution = (row: ExecutionRow): Execution =>
  Execution.rehydrate({
    id: row.id,
    orderId: row.order_id,
    lineId: row.line_id,
    quantity: row.quantity,
    effectiveAt: instant(row.effective_ms),
    actorId: row.actor_id,
    recordedAt: instant(row.recorded_ms),
    lineRevision: row.line_revision,
    authorizationId: row.authorization_id,
  });

export class PgExecutionRepository implements ExecutionRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(execution: Execution): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.executions
         (company_id, id, order_id, line_id, quantity, effective_at, actor_id, recorded_at,
          line_revision, authorization_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (company_id, id) do nothing`,
      [
        companyId,
        execution.id.value,
        execution.orderId.value,
        execution.lineId.value,
        execution.quantity.toDecimal(),
        encodeInstant(execution.effectiveAt),
        execution.actorId,
        encodeInstant(execution.recordedAt),
        execution.lineRevision,
        execution.authorizationId,
      ],
    );
    return inserted.rowCount === 1;
  }

  async findById(id: ExecutionId): Promise<Execution | null> {
    await lockFact(this.#session, "execution", id.value);
    const [found] = await this.#select("id", id.value);
    return found ?? null;
  }

  async listByOrder(orderId: OrderId): Promise<readonly Execution[]> {
    return this.#select("order_id", orderId.value);
  }

  async #select(column: "id" | "order_id", value: string): Promise<Execution[]> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<ExecutionRow>(
      `select id, order_id, line_id, quantity::text as quantity,
              ${epochMs("effective_at")} as effective_ms, actor_id,
              ${epochMs("recorded_at")} as recorded_ms, line_revision, authorization_id
         from workorder.executions
        where company_id = $1 and ${column} = $2
        order by seq`,
      [companyId, value],
    );
    return rows.map(toExecution);
  }
}

interface MaterialFactRow {
  readonly id: string;
  readonly order_id: string;
  readonly line_id: string;
  readonly kind: MaterialFactKind;
  readonly material_ref: string;
  readonly quantity: string;
  readonly unit: string;
  readonly actor_id: string;
  readonly reverses_fact_id: string | null;
  readonly origin_order_id: string | null;
  readonly origin_output_id: string;
  readonly recorded_ms: string;
}

const toMaterialFact = (row: MaterialFactRow): MaterialFact =>
  MaterialFact.rehydrate({
    id: row.id,
    orderId: row.order_id,
    lineId: row.line_id,
    kind: row.kind,
    materialRef: row.material_ref,
    quantity: row.quantity,
    unit: row.unit,
    actorId: row.actor_id,
    recordedAt: instant(row.recorded_ms),
    ...(row.reverses_fact_id === null ? {} : { reversesFactId: row.reverses_fact_id }),
    ...(row.origin_order_id === null
      ? {}
      : { origin: { orderId: row.origin_order_id, outputId: row.origin_output_id } }),
  });

export class PgMaterialFactRepository implements MaterialFactRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(fact: MaterialFact): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    const inserted = await this.#session.query(
      `insert into workorder.material_facts
         (company_id, id, order_id, line_id, kind, material_ref, quantity, unit, actor_id,
          origin_order_id, origin_output_id, recorded_at, reverses_fact_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       on conflict (company_id, id) do nothing`,
      [
        companyId,
        fact.id.value,
        fact.orderId.value,
        fact.lineId.value,
        fact.kind,
        fact.materialRef,
        fact.quantity.toDecimal(),
        fact.unit,
        fact.actorId,
        fact.origin?.orderId ?? null,
        fact.origin?.outputId ?? null,
        encodeInstant(fact.recordedAt),
        fact.reversesFactId ?? null,
      ],
    );
    return inserted.rowCount === 1;
  }

  async findById(id: MaterialFactId): Promise<MaterialFact | null> {
    await lockFact(this.#session, "material-fact", id.value);
    const [found] = await this.#select("id", id.value);
    return found ?? null;
  }

  async listByOrder(orderId: OrderId): Promise<readonly MaterialFact[]> {
    return this.#select("order_id", orderId.value);
  }

  async #select(column: "id" | "order_id", value: string): Promise<MaterialFact[]> {
    const { companyId } = this.#session.requireScope();
    const { rows } = await this.#session.query<MaterialFactRow>(
      `select id, order_id, line_id, kind, material_ref, quantity::text as quantity, unit, actor_id,
              origin_order_id, origin_output_id, ${epochMs("recorded_at")} as recorded_ms,
              reverses_fact_id
         from workorder.material_facts
        where company_id = $1 and ${column} = $2
        order by seq`,
      [companyId, value],
    );
    return rows.map(toMaterialFact);
  }
}
