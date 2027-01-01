/** Turnos: la exclusion de la base impide que dos del mismo tecnico se pisen (S27). */
import { Appointment, AppointmentError } from "@pazos-dev/workorder-core";
import type {
  AppointmentId,
  AppointmentListCriteria,
  AppointmentRepository,
  ListedAppointment,
  OrderId,
  StoredAppointmentDto,
} from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeBound, encodeInstant, epochMs } from "./values.js";

interface AppointmentRow {
  readonly id: string;
  readonly order_id: string;
  readonly line_id: string | null;
  readonly technician_id: string;
  readonly starts_ms: string;
  readonly ends_ms: string;
  readonly place: string;
  readonly status: StoredAppointmentDto["status"];
  readonly cancel_reason: string | null;
  readonly cancelled_by: string | null;
  readonly cancelled_ms: string | null;
  readonly version: number;
  readonly created_by: string;
  readonly created_ms: string;
  readonly position: string;
}

const toAppointment = (row: AppointmentRow): Appointment =>
  Appointment.rehydrate({
    id: row.id,
    orderId: row.order_id,
    lineId: row.line_id ?? undefined,
    technicianId: row.technician_id,
    from: Number(row.starts_ms),
    to: Number(row.ends_ms),
    place: row.place,
    status: row.status,
    cancellation:
      row.cancel_reason === null
        ? undefined
        : {
            reason: row.cancel_reason,
            actorId: row.cancelled_by ?? "",
            at: Number(row.cancelled_ms),
          },
    version: row.version,
    createdBy: row.created_by,
    createdAt: Number(row.created_ms),
  });

/** Columnas que cambian con el turno. */
function changingValues({ from, to, place, status, cancellation, version }: Appointment) {
  return [
    encodeInstant(from),
    encodeInstant(to),
    place,
    status,
    cancellation?.reason ?? null,
    cancellation?.actorId ?? null,
    cancellation === undefined ? null : encodeInstant(cancellation.at),
    version,
  ];
}

/** Traduce el choque de la exclusion; cualquier otro error pasa igual. */
async function rejectingOverlap<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    if (code === "23P01" && constraint === "appointments_technician_exclusion") {
      throw AppointmentError.overlap();
    }
    throw error;
  }
}

export class PgAppointmentRepository implements AppointmentRepository {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(appointment: Appointment): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    await this.#lockTechnician(companyId, appointment.technicianId);
    // El contador queda bloqueado hasta confirmar: nadie confirma despues una posicion menor.
    const { rows } = await this.#session.query<{ last_position: string }>(
      `insert into workorder.appointment_counters as counter (company_id, last_position)
       values ($1, 1)
       on conflict (company_id) do update set last_position = counter.last_position + 1
       returning last_position`,
      [companyId],
    );
    // El destino de conflicto es el id: sin el, `do nothing` tambien callaria la exclusion.
    const inserted = await rejectingOverlap(
      this.#session.query(
        `insert into workorder.appointments
           (company_id, id, order_id, line_id, technician_id, created_by, created_at, position,
            starts_at, ends_at, place, status, cancel_reason, cancelled_by, cancelled_at, version)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         on conflict (company_id, id) do nothing`,
        [
          companyId,
          appointment.id.value,
          appointment.orderId.value,
          appointment.lineId?.value ?? null,
          appointment.technicianId,
          appointment.createdBy,
          encodeInstant(appointment.createdAt),
          rows[0]?.last_position,
          ...changingValues(appointment),
        ],
      ),
    );
    return inserted.rowCount === 1;
  }

  async update(appointment: Appointment, expectedVersion: number): Promise<boolean> {
    const { companyId } = this.#session.requireScope();
    // Un cancelado sale de la exclusion y no espera a nadie. Sin bloqueo, cerrar dos ordenes con
    // los mismos tecnicos en distinto orden no puede trabarse.
    if (appointment.status !== "cancelled") {
      await this.#lockTechnician(companyId, appointment.technicianId);
    }
    const updated = await rejectingOverlap(
      this.#session.query(
        `update workorder.appointments
            set (starts_at, ends_at, place, status, cancel_reason, cancelled_by, cancelled_at,
                 version) = ($4, $5, $6, $7, $8, $9, $10, $11)
          where company_id = $1 and id = $2 and version = $3`,
        [companyId, appointment.id.value, expectedVersion, ...changingValues(appointment)],
      ),
    );
    return updated.rowCount === 1;
  }

  async findById(id: AppointmentId): Promise<Appointment | null> {
    const { companyId } = this.#session.requireScope();
    const [found] = await this.#select("company_id = $1 and id = $2", [companyId, id.value]);
    return found?.appointment ?? null;
  }

  async listByOrder(orderId: OrderId): Promise<readonly Appointment[]> {
    const filter = this.#where({ orderId: orderId.value });
    const found = await this.#select(`${filter.text} order by position`, filter.values);
    return found.map(({ appointment }) => appointment);
  }

  async list(
    criteria: AppointmentListCriteria,
    limit: number,
    afterPosition = 0,
  ): Promise<readonly ListedAppointment[]> {
    const filter = this.#where(criteria);
    const next = filter.values.length;
    return this.#select(
      `${filter.text} and position > $${next + 1} order by position limit $${next + 2}`,
      [...filter.values, afterPosition, limit],
    );
  }

  async count(criteria: AppointmentListCriteria): Promise<number> {
    const filter = this.#where(criteria);
    const { rows } = await this.#session.query<{ total: number }>(
      `select count(*)::int as total from workorder.appointments where ${filter.text}`,
      filter.values,
    );
    return rows[0]?.total ?? 0;
  }

  /**
   * Pone en fila las escrituras de un mismo tecnico hasta confirmar: sin esto, dos transacciones
   * que se cruzan contra la exclusion terminan en deadlock en vez de rechazar una.
   */
  async #lockTechnician(companyId: string, technicianId: string): Promise<void> {
    await this.#session.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
      JSON.stringify(["workorder.appointments", companyId, technicianId]),
    ]);
  }

  #where({ orderId, lineId, technicianId, status, from, to }: AppointmentListCriteria) {
    const values: unknown[] = [this.#session.requireScope().companyId];
    const clauses = ["company_id = $1"];
    const add = (value: unknown, clause: (parameter: string) => string) => {
      if (value === undefined) return;
      values.push(value);
      clauses.push(clause(`$${values.length}`));
    };
    add(orderId, (p) => `order_id = ${p}`);
    add(lineId, (p) => `line_id = ${p}`);
    add(technicianId, (p) => `technician_id = ${p}`);
    add(status, (p) => `status = ${p}`);
    add(from && encodeBound(from), (p) => `ends_at > ${p}::timestamptz`);
    add(to && encodeBound(to), (p) => `starts_at < ${p}::timestamptz`);
    return { text: clauses.join(" and "), values };
  }

  async #select(tail: string, values: unknown[]) {
    const { rows } = await this.#session.query<AppointmentRow>(
      `select id, order_id, line_id, technician_id, place, status, version, created_by, position,
              cancel_reason, cancelled_by, ${epochMs("cancelled_at")} as cancelled_ms,
              ${epochMs("starts_at")} as starts_ms, ${epochMs("ends_at")} as ends_ms,
              ${epochMs("created_at")} as created_ms
         from workorder.appointments
        where ${tail}`,
      values,
    );
    return rows.map((row) => ({ position: Number(row.position), appointment: toAppointment(row) }));
  }
}
