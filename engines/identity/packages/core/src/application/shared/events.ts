/**
 * Los eventos de dominio de T13, como **dato devuelto por el caso de uso** (D36).
 *
 * No hay bus, no hay emisor y no hay broker: el caso de uso arma la lista, la congela y la devuelve
 * en el mismo objeto que el hecho que la produjo. Quien decide que hacer con ella es el host —una
 * transaccion, una cola, una tabla de outbox— y esta capa no lo sabe ni lo puede saber. El outbox
 * transaccional queda fuera hasta que exista un consumidor que exija entrega garantizada (D36).
 *
 * Tres reglas que valen para los diez eventos y que las pruebas controlan una por una:
 *
 * 1. **Atomicos**: la lista se arma entera y viaja con el retorno. Un caso de uso que falla tira, y
 *    un tiro no tiene lista: nunca existe el estado "algunos eventos ya se emitieron". Por eso
 *    tampoco hay una llamada a nada antes de escribir.
 * 2. **Sin secretos**: un evento de un acto que tuvo un secreto en la mano —una contrasena, un token
 *    de invitacion, un token de sesion— lleva ids opacos y el instante, nunca el secreto, ni su hash,
 *    ni el correo en claro. El host ya tiene lo que necesita: el token viaja en el resultado del caso
 *    de uso y el correo lo puso el host.
 * 3. **Congelados**: cada evento y cada lista que un evento lleva adentro estan congelados. El
 *    consumidor puede guardarlos, no reescribirlos.
 *
 * Los ids son opacos y en texto, como en los puertos: el motor no los interpreta, no los ordena y no
 * los descompone. El instante es epoch en milisegundos —no un `Date`— porque `Object.freeze` no
 * congela un `Date` y un evento congelado que se puede mover no esta congelado.
 */

/** Los diez hechos que el plan nombra. El plan no tiene mas, y agregar uno es una decision, no un refactor. */
export type IdentityEventType =
  | "UserRegistered"
  | "CompanyCreated"
  | "MemberInvited"
  | "MemberJoined"
  | "MemberRemoved"
  | "RoleAssigned"
  | "RolePermissionsChanged"
  | "CompanySuspended"
  | "SessionRevoked"
  | "OwnershipTransferred";

/** Lo comun a todos: el `type` que discrimina la union y el instante en que el hecho ocurrio. */
export interface IdentityEventBase {
  readonly type: IdentityEventType;
  /** Epoch en milisegundos, tomado del `Clock` del host. */
  readonly occurredAt: number;
}

/**
 * Alguien se dio de alta (S5, D40).
 *
 * Lleva el id del usuario y nada mas: ni el correo —que es un dato personal y la clave del padron de
 * usuarios (L21)— ni la contrasena, que en este acto existio en claro en la memoria del core.
 */
export interface UserRegisteredEvent extends IdentityEventBase {
  readonly type: "UserRegistered";
  readonly userId: string;
}

/**
 * Nacio una compania con su primer owner (D22).
 *
 * El primer owner no queda sin nombrar: su membresia viaja en el `MemberJoined` que acompaña a este
 * evento, porque las dos filas se escribieron en la misma unidad de trabajo.
 */
export interface CompanyCreatedEvent extends IdentityEventBase {
  readonly type: "CompanyCreated";
  readonly companyId: string;
}

/**
 * Se emitio una invitacion, que reserva un asiento desde ese momento (S15, D19).
 *
 * **Sin correo y sin token.** El token crudo es el secreto que abre la membresia y viaja una sola vez
 * en el resultado del caso de uso, para que el host lo transporte (D32); el correo lo puso el host en
 * la entrada y no necesita que se lo devuelvan. `expiresAt` va como epoch por la misma razon que
 * `occurredAt`: es un dato, no un reloj vivo.
 */
export interface MemberInvitedEvent extends IdentityEventBase {
  readonly type: "MemberInvited";
  readonly companyId: string;
  readonly invitationId: string;
  readonly roleIds: readonly string[];
  readonly expiresAt: number;
}

/**
 * Una membresia activa quedo escrita: el primer owner de un alta, un miembro sumado o un invitado
 * que acepto (D40, D25).
 *
 * Es el mismo hecho en los tres caminos y no lleva el correo ni el rol: la membresia nombra al
 * usuario y a la compania, y los roles que tenga se leen de la fila.
 */
export interface MemberJoinedEvent extends IdentityEventBase {
  readonly type: "MemberJoined";
  readonly companyId: string;
  readonly membershipId: string;
  readonly userId: string;
}

/**
 * Una membresia quedo dada de baja definitiva, por mano de otro o por decision propia (D22).
 *
 * Es la unica operacion que libera un asiento (D26), y el evento no distingue los dos caminos: quien
 * consuma tiene el `membershipId` y el actor lo sabe el host, que es quien lo autentico.
 */
export interface MemberRemovedEvent extends IdentityEventBase {
  readonly type: "MemberRemoved";
  readonly companyId: string;
  readonly membershipId: string;
  readonly userId: string;
}

/** Se sumo un rol a una membresia (S19). Ids opacos: el motor no conoce roles por nombre (D23). */
export interface RoleAssignedEvent extends IdentityEventBase {
  readonly type: "RoleAssigned";
  readonly companyId: string;
  readonly membershipId: string;
  readonly roleId: string;
}

/**
 * Se reescribieron las claves de permiso de un rol (S13, D17).
 *
 * Las claves viajan completas porque el cambio **es** el conjunto nuevo: sin ellas el consumidor
 * tendria que releer el rol y adivinar que cambio. No hay permisos del actor aca; un evento que
 * repita lo que alguien puede hacer es un mapa de privilegios en un log (D37).
 */
export interface RolePermissionsChangedEvent extends IdentityEventBase {
  readonly type: "RolePermissionsChanged";
  readonly companyId: string;
  readonly roleId: string;
  readonly permissionKeys: readonly string[];
}

/** La compania quedo suspendida: reversible, y sus membresias y asientos no se tocan (D30, S20). */
export interface CompanySuspendedEvent extends IdentityEventBase {
  readonly type: "CompanySuspended";
  readonly companyId: string;
}

/**
 * Una sesion dejo de servir porque alguien la cerro o porque algo la tumbo (S7, D33).
 *
 * Lleva el id de la sesion, el usuario y la compania activa de esa sesion. **Nunca el token ni su
 * hash**: el hash es la llave con la que se busca la fila (D39), y un evento con el hash es un evento
 * con la llave.
 */
export interface SessionRevokedEvent extends IdentityEventBase {
  readonly type: "SessionRevoked";
  readonly sessionId: string;
  readonly userId: string;
  readonly companyId: string;
}

/**
 * El ownership paso de una membresia a otra, en un traspaso explicito (S18, D22).
 *
 * Los dos extremos, porque la transferencia es un traspaso y no una suma: quien cede pierde el rol y
 * quien recibe lo gana, y sin el extremo que cede el evento contaria la mitad del hecho.
 */
export interface OwnershipTransferredEvent extends IdentityEventBase {
  readonly type: "OwnershipTransferred";
  readonly companyId: string;
  readonly fromMembershipId: string;
  readonly toMembershipId: string;
}

/** La union discriminada por `type`: un `switch` sobre el tipo alcanza para cubrir los diez. */
export type IdentityEvent =
  | UserRegisteredEvent
  | CompanyCreatedEvent
  | MemberInvitedEvent
  | MemberJoinedEvent
  | MemberRemovedEvent
  | RoleAssignedEvent
  | RolePermissionsChangedEvent
  | CompanySuspendedEvent
  | SessionRevokedEvent
  | OwnershipTransferredEvent;

/** Los datos de cada evento, sin el `type` que ya sabe el constructor. */
export interface UserRegisteredProps {
  readonly userId: string;
  readonly occurredAt: number;
}

export interface CompanyCreatedProps {
  readonly companyId: string;
  readonly occurredAt: number;
}

export interface MemberInvitedProps {
  readonly companyId: string;
  readonly invitationId: string;
  readonly roleIds: readonly string[];
  readonly expiresAt: number;
  readonly occurredAt: number;
}

export interface MemberJoinedProps {
  readonly companyId: string;
  readonly membershipId: string;
  readonly userId: string;
  readonly occurredAt: number;
}

export interface MemberRemovedProps {
  readonly companyId: string;
  readonly membershipId: string;
  readonly userId: string;
  readonly occurredAt: number;
}

export interface RoleAssignedProps {
  readonly companyId: string;
  readonly membershipId: string;
  readonly roleId: string;
  readonly occurredAt: number;
}

export interface RolePermissionsChangedProps {
  readonly companyId: string;
  readonly roleId: string;
  readonly permissionKeys: readonly string[];
  readonly occurredAt: number;
}

export interface CompanySuspendedProps {
  readonly companyId: string;
  readonly occurredAt: number;
}

export interface SessionRevokedProps {
  readonly sessionId: string;
  readonly userId: string;
  readonly companyId: string;
  readonly occurredAt: number;
}

export interface OwnershipTransferredProps {
  readonly companyId: string;
  readonly fromMembershipId: string;
  readonly toMembershipId: string;
  readonly occurredAt: number;
}

/**
 * El constructor de los eventos (D36) y de la lista que los lleva.
 *
 * Los casos de uso no arman literales: piden el evento por nombre, con los ids del hecho, y reciben
 * un objeto congelado. El `type` no se puede pasar por props a proposito —es lo que discrimina la
 * union— y las listas que un evento lleva adentro se copian y se congelan, para que el consumidor no
 * pueda cambiar el hecho despues de recibirlo.
 *
 * `of` es la lista: un array congelado, incluso vacio. Un caso de uso que no produjo ningun evento
 * devuelve `of()` y no `undefined`, asi el host no tiene que preguntar si hay.
 */
export class IdentityEvents {
  private constructor() {}

  static userRegistered(props: UserRegisteredProps): UserRegisteredEvent {
    return Object.freeze({
      type: "UserRegistered",
      occurredAt: props.occurredAt,
      userId: props.userId,
    });
  }

  static companyCreated(props: CompanyCreatedProps): CompanyCreatedEvent {
    return Object.freeze({
      type: "CompanyCreated",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
    });
  }

  static memberInvited(props: MemberInvitedProps): MemberInvitedEvent {
    return Object.freeze({
      type: "MemberInvited",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
      invitationId: props.invitationId,
      roleIds: Object.freeze([...props.roleIds]),
      expiresAt: props.expiresAt,
    });
  }

  static memberJoined(props: MemberJoinedProps): MemberJoinedEvent {
    return Object.freeze({
      type: "MemberJoined",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
      membershipId: props.membershipId,
      userId: props.userId,
    });
  }

  static memberRemoved(props: MemberRemovedProps): MemberRemovedEvent {
    return Object.freeze({
      type: "MemberRemoved",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
      membershipId: props.membershipId,
      userId: props.userId,
    });
  }

  static roleAssigned(props: RoleAssignedProps): RoleAssignedEvent {
    return Object.freeze({
      type: "RoleAssigned",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
      membershipId: props.membershipId,
      roleId: props.roleId,
    });
  }

  static rolePermissionsChanged(props: RolePermissionsChangedProps): RolePermissionsChangedEvent {
    return Object.freeze({
      type: "RolePermissionsChanged",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
      roleId: props.roleId,
      permissionKeys: Object.freeze([...props.permissionKeys]),
    });
  }

  static companySuspended(props: CompanySuspendedProps): CompanySuspendedEvent {
    return Object.freeze({
      type: "CompanySuspended",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
    });
  }

  static sessionRevoked(props: SessionRevokedProps): SessionRevokedEvent {
    return Object.freeze({
      type: "SessionRevoked",
      occurredAt: props.occurredAt,
      sessionId: props.sessionId,
      userId: props.userId,
      companyId: props.companyId,
    });
  }

  static ownershipTransferred(props: OwnershipTransferredProps): OwnershipTransferredEvent {
    return Object.freeze({
      type: "OwnershipTransferred",
      occurredAt: props.occurredAt,
      companyId: props.companyId,
      fromMembershipId: props.fromMembershipId,
      toMembershipId: props.toMembershipId,
    });
  }

  /** La lista que viaja en el resultado: congelada y nunca `undefined`. */
  static of(...events: readonly IdentityEvent[]): readonly IdentityEvent[] {
    return Object.freeze([...events]);
  }
}
