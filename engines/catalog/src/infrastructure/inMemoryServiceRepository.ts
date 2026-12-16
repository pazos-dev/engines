import type Service from "../core/domain/service/service.js";
import { encodeServiceCursor, type ServiceCursor } from "../core/domain/service/serviceCursor.js";
import type { ServiceFilter, ServicePage } from "../core/domain/service/serviceQuery.js";
import type ServiceRepository from "../core/domain/service/serviceRepository.js";
import { foldText } from "../core/domain/shared/foldText.js";

/** Servicio con su nombre ya plegado: se pliega una vez y se reusa. */
interface FoldedService {
  readonly service: Service;
  readonly key: string;
}

/** Orden por nombre plegado, con desempate final por id: páginas estables. */
const byFoldedName = (left: FoldedService, right: FoldedService): number => {
  if (left.key !== right.key) {
    return left.key < right.key ? -1 : 1;
  }

  if (left.service.id === right.service.id) {
    return 0;
  }

  return left.service.id < right.service.id ? -1 : 1;
};

/** Orden por id: `findAll` devuelve siempre el mismo recorrido. */
const byId = (left: Service, right: Service): number => {
  if (left.id === right.id) {
    return 0;
  }

  return left.id < right.id ? -1 : 1;
};

/**
 * Indica si la fila va estrictamente después de la posición del cursor.
 *
 * La comparación es la del keyset y va en el orden de la página: nombre plegado y
 * después id.
 */
const afterCursor = (entry: FoldedService, cursor: ServiceCursor): boolean =>
  entry.key > cursor.nameFolded ||
  (entry.key === cursor.nameFolded && entry.service.id > cursor.id);

/** Decide si el servicio pasa el filtro de categoría y global. */
const matchesCategory = (service: Service, filter: ServiceFilter): boolean => {
  // Ausente es sin filtro de categoría: `includeGlobal` no filtra nada.
  if (filter.categoryIds === undefined) {
    return true;
  }

  if (service.categoryId === null) {
    return filter.includeGlobal === true;
  }

  return filter.categoryIds.includes(service.categoryId);
};

/**
 * Guarda los servicios en memoria: sirve para probar el motor sin base de datos.
 *
 * El alta y el reemplazo son el mismo upsert sin control de revisión, y la baja de
 * un id inexistente no falla, igual que en categorías.
 */
export default class InMemoryServiceRepository implements ServiceRepository {
  /** Los servicios guardados, indexados por id. */
  private readonly stored = new Map<string, Service>();

  async findById(id: string): Promise<Service | null> {
    return this.stored.get(id) ?? null;
  }

  async findAll(): Promise<readonly Service[]> {
    return [...this.stored.values()].toSorted(byId);
  }

  async save(service: Service): Promise<void> {
    this.stored.set(service.id, service);
  }

  async remove(id: string): Promise<void> {
    this.stored.delete(id);
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    const folded = filter.text === undefined ? null : foldText(filter.text);

    // Un solo plegado por servicio: el filtro, el orden y el keyset reusan la clave.
    const entries: FoldedService[] = [...this.stored.values()].map((service) => ({
      service,
      key: foldText(service.name),
    }));

    // Copia ordenada: el orden guardado no cambia por consultar.
    const matches = entries
      .filter((entry) => folded === null || entry.key.includes(folded))
      .filter((entry) => matchesCategory(entry.service, filter))
      .toSorted(byFoldedName);

    // Con cursor la ventana arranca después de la posición; se lee una fila de más
    // para saber si hay página siguiente.
    const cursor = filter.cursor;
    const remaining =
      cursor === undefined ? matches : matches.filter((entry) => afterCursor(entry, cursor));
    const window = remaining.slice(0, filter.limit + 1);
    const delivered = window.slice(0, filter.limit);
    const last = delivered[delivered.length - 1];

    return {
      items: delivered.map((entry) => entry.service),
      // Total del filtro completo, no el de la ventana devuelta.
      total: matches.length,
      // La última página no emite cursor: no hay nada después.
      nextCursor:
        window.length > filter.limit && last !== undefined
          ? encodeServiceCursor({ nameFolded: last.key, id: last.service.id })
          : null,
    };
  }
}
