import { CompanyScope, OrderId } from "../../domain/index.js";
import type { WorkOrder } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { changeOrder, requireActor } from "../orders/command-support.js";
import type { OrderChangeResult } from "../orders/dto.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import type { ReadSecretInput, RemoveSecretInput, SecretDto, SetSecretInput } from "./dto.js";
import type { SecretCipher } from "./ports.js";

/**
 * El error del cifrador se descarta entero: su mensaje o su causa podrian traer la clave. Tampoco
 * se acepta un resultado vacio.
 */
async function ciphered(call: () => Promise<string>): Promise<string> {
  let value: unknown;
  try {
    value = await call();
  } catch {
    throw WorkOrderApplicationError.secretCipherFailed();
  }
  if (typeof value !== "string" || value === "") {
    throw WorkOrderApplicationError.secretCipherFailed();
  }
  return value;
}

/**
 * La orden se bloquea antes que la fila de la clave, igual que al entregar o cerrar: en otro orden
 * dos transacciones se esperarian entre si.
 */
const lockOrder = (tx: WorkOrderTransaction, order: WorkOrder) => tx.orders.findForUpdate(order.id);

/** Claves de acceso de los equipos (S32, R7); quien puede usarlas lo decide el host. */
export class SecretCommands {
  private constructor() {}

  /**
   * Guarda o reemplaza la clave de una entrada de una orden abierta. La huella de reintento no
   * incluye la clave, que si es corta se podria adivinar por fuerza bruta: repetir la clave
   * idempotente con otra clave de equipo repite el primer resultado.
   */
  static setSecret(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: SetSecretInput,
    cipher: SecretCipher,
  ): Promise<OrderChangeResult> {
    input = capture.setSecret(input);
    const { itemId, secret } = input;
    const { companyId } = CompanyScope.from(scope);
    if (typeof secret !== "string" || secret === "") {
      return Promise.reject(WorkOrderApplicationError.invalidSecret());
    }
    return changeOrder(
      unitOfWork,
      scope,
      "set-item-secret",
      input,
      { itemId },
      async (order, _actorId, _at, _newId, tx) => {
        const next = order.secretStored(itemId);
        const context = { companyId, orderId: order.id.value, itemId };
        const ciphertext = await ciphered(() => cipher.encrypt(secret, context));
        // Solo el cifrado se guarda, y PostgreSQL no admite el caracter nulo en texto.
        if (ciphertext === secret || ciphertext.includes("\0")) {
          throw WorkOrderApplicationError.secretCipherFailed();
        }
        await lockOrder(tx, order);
        await tx.secrets.save(order.id, itemId, ciphertext);
        return { order: next };
      },
    );
  }

  static removeSecret(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RemoveSecretInput,
  ): Promise<OrderChangeResult> {
    input = capture.removeSecret(input);
    const { itemId } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "remove-item-secret",
      input,
      { itemId },
      async (order, _actorId, _at, _newId, tx) => {
        const next = order.secretRemoved(itemId);
        await lockOrder(tx, order);
        if (!(await tx.secrets.delete(order.id, itemId))) {
          throw WorkOrderApplicationError.secretNotFound();
        }
        return { order: next };
      },
    );
  }

  /**
   * Lectura auditada: bloquea la orden, asi que una entrega o un cierre concurrente espera o ya
   * borro la clave. Solo se devuelve despues de registrar quien la leyo y cuando.
   */
  static async readSecret(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ReadSecretInput,
    cipher: SecretCipher,
  ): Promise<SecretDto> {
    const { orderId, itemId } = capture.readSecret(input);
    const authorized = CompanyScope.from(scope);
    const actorId = requireActor(authorized);
    const { companyId } = authorized;
    const id = new OrderId(orderId);
    return unitOfWork.run(authorized, async (tx) => {
      const order = await tx.orders.findForUpdate(id);
      if (order === null) throw WorkOrderApplicationError.orderNotFound();
      order.requireItem(itemId);
      const ciphertext = await tx.secrets.find(id, itemId);
      if (ciphertext === null) throw WorkOrderApplicationError.secretNotFound();
      const context = { companyId, orderId, itemId };
      const secret = await ciphered(() => cipher.decrypt(ciphertext, context));
      await tx.history.append({
        subject: { kind: "order", id: orderId },
        operation: "read-item-secret",
        revision: order.revision,
        actorId,
        at: tx.clock.now().toISOString(),
        details: { itemId },
      });
      return { orderId, itemId, secret };
    });
  }
}
