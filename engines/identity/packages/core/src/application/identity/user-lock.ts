import type { CompanyId, UserId } from "../../domain/shared/index.js";
import type { UserUnitOfWork } from "./ports.js";

/** Ejecuta `work` con las companias ordenadas bloqueadas antes que el usuario (T23, A13). */
export function runLockedForUser<T>(
  unitOfWork: UserUnitOfWork,
  userId: UserId,
  companyIds: readonly CompanyId[],
  work: () => Promise<T>,
): Promise<T> {
  const sorted = [...new Map(companyIds.map((id) => [id.value, id])).values()].toSorted(
    (left, right) => left.value.localeCompare(right.value),
  );

  return unitOfWork.runLockedWithCompanies(userId, sorted, work);
}
