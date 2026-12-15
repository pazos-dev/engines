/**
 * Una entrada de auditoria de seguridad (D37, T13): que se hizo, sobre que recurso, en que compania,
 * quien lo hizo y cuando, con el cambio relevante.
 *
 * Es **dato**, y el core no la escribe. El motor declara el puerto (`AuditWriter`) y el host lo
 * implementa con su tabla `security_audit`; la escritura la hace el adaptador, adentro de la misma
 * transaccion que el hecho auditado, porque un hecho sin su renglon de auditoria es un hecho sin
 * historia. Meter la escritura adentro de cada caso de uso habria cambiado sus firmas para agregar
 * algo que el adaptador puede hacer en el mismo lugar donde ya escribe el hecho.
 *
 * `actorUserId` y `companyId` son opcionales porque hay actos que no tienen uno de los dos: un login
 * fallido no tiene actor probado ni compania, y hay que poder auditarlo igual —es justamente el acto
 * que mas interesa auditar—. `changes` es la lista de campos que cambiaron, con su valor anterior y
 * el nuevo en texto: alcanza para reconstruir un cambio de estado sin guardar la fila entera.
 *
 * La forma es cerrada: no hay un campo `payload`, ni un `metadata` libre. Un campo libre es donde
 * terminan las contrasenas y los tokens.
 */

import { ApplicationError } from "./errors/application-error.js";

/** Raiz de los errores de la entrada de auditoria. */
export class AuditEntryError extends ApplicationError {
  /** El `correlation_id` persistido tiene un check de 1..200 caracteres en la base (A6). */
  static invalidCorrelationId(length: number): AuditEntryError {
    return new AuditEntryError(
      `the audit correlation id must be between 1 and 200 characters, got ${length}`,
      "InvalidAuditCorrelationIdError",
    );
  }
}

/** Un campo que cambio, con los dos extremos en texto. */
export interface AuditChange {
  readonly field: string;
  /** El valor anterior, cuando habia uno. Ausente en un alta. */
  readonly from?: string;
  /** El valor nuevo, cuando queda uno. Ausente en una baja. */
  readonly to?: string;
}

/** El desenlace del acto auditado: aceptado o rechazado (A6). */
export type AuditResult = "accepted" | "rejected";

/** Los datos con los que se arma una entrada de auditoria. */
export interface AuditEntryProps {
  /** Que se hizo, con el vocabulario del host (`member.invited`, `session.revoked`, ...). */
  readonly action: string;
  /** Sobre que clase de recurso (`invitation`, `session`, `role`, `company`, ...). */
  readonly resourceType: string;
  /** El id opaco del recurso afectado. */
  readonly resourceId: string;
  /** Epoch en milisegundos, tomado del `Clock` del host: el core no lee el reloj. */
  readonly occurredAt: number;
  /** Quien lo hizo, si el acto tiene un actor probado. */
  readonly actorUserId?: string | undefined;
  /** En que compania, si el acto ocurre dentro de una. */
  readonly companyId?: string | undefined;
  /** Los campos que cambiaron. Ausente es "no cambio ningun campo", no "no se sabe". */
  readonly changes?: readonly AuditChange[] | undefined;
  /** Si la operacion se acepto o se rechazo (A6). */
  readonly result?: AuditResult | undefined;
  /** Identificador de correlacion de la request, cuando el host lo aporta. */
  readonly correlationId?: string | undefined;
}

/** Los datos de una entrada sin el resultado, que lo fija la fabrica nombrada. */
export type AuditAcceptedProps = Omit<AuditEntryProps, "result">;

/**
 * La entrada, congelada al construirla.
 *
 * El constructor valida el largo de `correlationId` (1..200) porque la base tiene ese check: una
 * entrada con un valor invalido se rechaza con nombre antes de llegar a un `23514` crudo. Ademas
 * **congela** la entrada y la lista de cambios para que quien la reciba no pueda reescribir lo que ya
 * se audito.
 *
 * Las dos reglas que el adaptador tiene que honrar estan en la documentacion de `AuditWriter`.
 */
export class AuditEntry {
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly occurredAt: number;
  readonly actorUserId?: string;
  readonly companyId?: string;
  readonly changes: readonly AuditChange[];
  readonly result?: AuditResult;
  readonly correlationId?: string | undefined;

  constructor(props: AuditEntryProps) {
    this.action = props.action;
    this.resourceType = props.resourceType;
    this.resourceId = props.resourceId;
    this.occurredAt = props.occurredAt;

    if (props.actorUserId !== undefined) {
      this.actorUserId = props.actorUserId;
    }

    if (props.companyId !== undefined) {
      this.companyId = props.companyId;
    }

    if (props.result !== undefined) {
      this.result = props.result;
    }

    if (props.correlationId !== undefined) {
      const length = typeof props.correlationId === "string" ? [...props.correlationId].length : 0;

      if (typeof props.correlationId !== "string" || length < 1 || length > 200) {
        throw AuditEntryError.invalidCorrelationId(length);
      }

      this.correlationId = props.correlationId;
    }

    this.changes = Object.freeze(
      (props.changes ?? []).map((change) => Object.freeze({ ...change })),
    );
    Object.freeze(this);
  }

  static accepted(props: AuditAcceptedProps): AuditEntry {
    return new AuditEntry({ ...props, result: "accepted" });
  }

  static rejected(props: AuditAcceptedProps): AuditEntry {
    return new AuditEntry({ ...props, result: "rejected" });
  }
}
