import type { CompanyScope } from "../../domain/index.js";
import type { CostingTransaction, CostingUnitOfWork } from "./ports.js";

/** Ejecuta lecturas sobre una instantanea consistente cuando el adaptador la ofrece. */
export async function runWithReadSnapshot<T>(
  unitOfWork: CostingUnitOfWork,
  scope: CompanyScope,
  work: (tx: CostingTransaction) => Promise<T>,
): Promise<T> {
  if (typeof unitOfWork.runReadOnly === "function") {
    return unitOfWork.runReadOnly(scope, work);
  }
  return unitOfWork.run(scope, work);
}
