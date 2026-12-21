/** Identidad de un mensaje recibido por un consumidor, con su productor de origen. */
export interface InboxMessageRequest {
  readonly producer: string;
  readonly consumer: string;
  readonly messageId: string;
}

/**
 * Registro de mensajes ya procesados por consumidor. `record` inserta el efecto en la transaccion
 * en curso y devuelve false cuando el mensaje ya estaba registrado.
 */
export interface InboxStore {
  record(request: InboxMessageRequest): Promise<boolean>;
}
