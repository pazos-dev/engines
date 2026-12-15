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

/** Un campo que cambio, con los dos extremos en texto. */
export interface AuditChange {
  readonly field: string;
  /** El valor anterior, cuando habia uno. Ausente en un alta. */
  readonly from?: string;
  /** El valor nuevo, cuando queda uno. Ausente en una baja. */
  readonly to?: string;
}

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
  readonly actorUserId?: string;
  /** En que compania, si el acto ocurre dentro de una. */
  readonly companyId?: string;
  /** Los campos que cambiaron. Ausente es "no cambio ningun campo", no "no se sabe". */
  readonly changes?: readonly AuditChange[];
}

/**
 * La entrada, congelada al construirla.
 *
 * El constructor no valida la forma: los tipos ya la exigen en tiempo de compilacion y una entrada
 * mal armada la arma el adaptador, que es quien tiene el dato. Lo que si hace es **congelar** —la
 * entrada y la lista de cambios— para que quien la reciba no pueda reescribir lo que ya se audito.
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

    this.changes = Object.freeze(
      (props.changes ?? []).map((change) => Object.freeze({ ...change })),
    );
    Object.freeze(this);
  }
}
