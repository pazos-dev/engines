import type { Company } from "../../domain/company/index.js";
import type { CompanyId } from "../../domain/shared/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { IdentityEvent } from "../shared/index.js";
import { CompanyManagementError } from "./errors.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";

/**
 * Lo que devuelve una transicion de estado de la compania: la compania como quedo guardada y los
 * eventos del hecho (D36).
 *
 * `transitionCompany` no inventa eventos: devuelve la lista vacia y es el caso de uso que **nombra**
 * el hecho —`SuspendCompany` con `CompanySuspended`— el que agrega el suyo. Asi archivar no arrastra
 * un evento que el plan no define, y agregar uno manana es una linea, no un cambio de forma.
 */
export interface CompanyTransitionResult {
  readonly company: Company;
  readonly events: readonly IdentityEvent[];
}

/**
 * Aplicar una transicion del agregado bajo el bloqueo de la compania (D16, D24, D30).
 *
 * El orden es el de la decision, y no es intercambiable:
 *
 * 1. Se abre la unidad de trabajo **de la compania** (`runLocked`). A partir de aca el adaptador ya
 *    bloqueo la fila de `company`, asi que dos transiciones simultaneas se serializan.
 * 2. Se lee la compania **adentro** del bloqueo. Leerla antes dejaria la transicion a merced de otra
 *    escritura: dos requests sobre la misma fila decidirian contra el mismo estado viejo.
 * 3. La transicion la decide el agregado (`suspend`, `archive`), nunca este codigo. La matriz de D30
 *    vive ahi y una transicion no listada tira `CompanyError.cannotTransition` con los dos extremos
 *    nombrados.
 * 4. Se persiste el resultado y **solo** si el agregado acepto. Un rechazo no escribe nada.
 *
 * Vive una sola vez porque suspender y archivar —y las transiciones de la segunda mitad de T10— son el
 * mismo procedimiento con distinto metodo del agregado; varias copias serian varias oportunidades de
 * bloquear tarde o de leer afuera.
 */
export async function transitionCompany(
  companies: CompanyRepository,
  unitOfWork: CompanyUnitOfWork,
  companyId: CompanyId,
  transition: (company: Company) => Company,
  onChanged?: (company: Company) => Promise<void>,
): Promise<CompanyTransitionResult> {
  const company = await unitOfWork.runLocked(companyId, async () => {
    const loaded = await requireCompany(companies, companyId);
    const changed = transition(loaded);

    await companies.update(changed);
    await onChanged?.(changed);

    return changed;
  });

  return { company, events: IdentityEvents.of() };
}

/**
 * La compania que se va a mutar.
 *
 * Ausente no es lo mismo que inactiva: una compania archivada existe y su transicion la rechaza el
 * agregado con su propio error, mientras que una fila que no esta es un error de la capa de
 * aplicacion. Mezclarlos dejaria el agregado sin poder decir que transicion fallo.
 */
async function requireCompany(
  companies: CompanyRepository,
  companyId: CompanyId,
): Promise<Company> {
  const company = await companies.findById(companyId);

  if (company === null) {
    throw CompanyManagementError.notFound(companyId);
  }

  return company;
}
