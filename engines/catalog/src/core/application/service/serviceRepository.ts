import type Service from "../../domain/service/service.js";
import type { ServiceFilter, ServicePage } from "./serviceQuery.js";

/** El servicio guardado con su revision: la revision es del agregado entero. */
export interface ServiceState {
  readonly service: Service;
  readonly revision: number;
}

/** Puerto de persistencia de servicios. */
export default interface ServiceRepository {
  findById(id: string): Promise<Service | null>;
  stateOf(id: string): Promise<ServiceState | null>;
  findAll(): Promise<readonly Service[]>;
  /** Guarda un servicio nuevo en revision 1; rechaza con SERVICE_ALREADY_EXISTS si el id existe. */
  insert(service: Service): Promise<void>;
  /** Reemplaza el servicio en expectedRevision + 1; rechaza con SERVICE_NOT_FOUND o SERVICE_STALE. */
  update(service: Service, expectedRevision: number): Promise<void>;
  remove(id: string): Promise<void>;
  /** Ventana pedida más el total del filtro completo, ordenada por `(nameFolded, id)`. */
  search(filter: ServiceFilter): Promise<ServicePage>;
}
