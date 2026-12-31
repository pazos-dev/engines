/** Hechos de cierre y entrega; los instantes van en milisegundos de epoca. */
export interface ThingRef {
  readonly kind: "item" | "output";
  readonly id: string;
}

export interface Reopening {
  readonly at: number;
  readonly actorId: string;
  readonly reason: string;
}

/** La orden esta cerrada mientras su ultimo cierre no tenga reapertura. */
export interface Closure {
  readonly at: number;
  readonly actorId: string;
  readonly reason?: string;
  readonly reopened?: Reopening;
}

export interface Handover {
  readonly id: string;
  readonly things: readonly ThingRef[];
  readonly receivedBy: string;
  readonly handedOverBy: string;
  readonly at: number;
  /** Numero de cierre en el que se entrego, desde 1. */
  readonly closure: number;
}
