import type { PoolClient } from "pg";

export type ConfigurationLockMode = "none" | "shared" | "exclusive";

export interface PgTx {
  readonly client: PoolClient;
  readonly companyId: string;
  readonly heldLocks: Set<string>;
  readonly readOnly: boolean;
  configLock: ConfigurationLockMode;
}

export const CONFIGURATION_LOCK_NAMESPACE = "valuation:config";

export function createPgTx(
  client: PoolClient,
  companyId: string,
  options: { readonly readOnly?: boolean } = {},
): PgTx {
  return {
    client,
    companyId,
    heldLocks: new Set(),
    readOnly: options.readOnly ?? false,
    configLock: "none",
  };
}

async function advisoryLock(tx: PgTx, key: string): Promise<void> {
  if (tx.readOnly || tx.heldLocks.has(key)) {
    return;
  }
  tx.heldLocks.add(key);
  await tx.client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
}

// Bloqueo de configuracion por empresa con namespace propio de dos enteros, separado de los
// bloqueos de par y origen que usan la clave de un entero. Compartido serializa registros contra
// cambios de configuracion; exclusivo serializa los cambios entre si.
export async function acquireConfigurationLock(
  tx: PgTx,
  mode: "shared" | "exclusive",
): Promise<void> {
  if (mode === "shared") {
    if (tx.configLock !== "none") {
      return;
    }
    await tx.client.query("select pg_advisory_xact_lock_shared(hashtext($1), hashtext($2))", [
      CONFIGURATION_LOCK_NAMESPACE,
      tx.companyId,
    ]);
    tx.configLock = "shared";
    return;
  }
  if (tx.configLock === "exclusive") {
    return;
  }
  await tx.client.query("select pg_advisory_xact_lock(hashtext($1), hashtext($2))", [
    CONFIGURATION_LOCK_NAMESPACE,
    tx.companyId,
  ]);
  tx.configLock = "exclusive";
}
// Bloqueo estable por (empresa, articulo, deposito): serializa cronologia, lectura-modificacion de
// estado y consumo de capas sin bloquear pares distintos.
export async function lockCostPair(
  tx: PgTx,
  articleId: string,
  warehouseId: string,
): Promise<void> {
  await advisoryLock(tx, JSON.stringify(["valuation:pair", tx.companyId, articleId, warehouseId]));
}

// Bloqueo por origen opaco: un reintento concurrente espera al primero y ve el registro guardado
// antes de intentar consumir estado.
export async function lockSource(tx: PgTx, kind: string, referenceId: string): Promise<void> {
  await advisoryLock(tx, JSON.stringify(["valuation:source", tx.companyId, kind, referenceId]));
}

export function pgErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}
