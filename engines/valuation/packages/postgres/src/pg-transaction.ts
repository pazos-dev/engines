import type { PoolClient } from "pg";

export interface PgTx {
  readonly client: PoolClient;
  readonly companyId: string;
  readonly heldLocks: Set<string>;
}

export function createPgTx(client: PoolClient, companyId: string): PgTx {
  return { client, companyId, heldLocks: new Set() };
}

async function advisoryLock(tx: PgTx, key: string): Promise<void> {
  if (tx.heldLocks.has(key)) {
    return;
  }
  tx.heldLocks.add(key);
  await tx.client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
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
