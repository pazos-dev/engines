import {
  encodeServiceCursor,
  type ServiceCursor,
} from "../core/application/service/serviceCursor.js";
import type { ServiceFilter, ServicePage } from "../core/application/service/serviceQuery.js";
import {
  ServiceAlreadyExistsError,
  ServiceNotFoundError,
  ServiceStaleError,
} from "../core/application/service/serviceErrors.js";
import type ServiceRepository from "../core/application/service/serviceRepository.js";
import type { ServiceState } from "../core/application/service/serviceRepository.js";
import type Service from "../core/domain/service/service.js";
import CompanyId from "../core/domain/shared/companyId.js";
import { foldText } from "../core/domain/shared/foldText.js";

interface StoredService {
  readonly service: Service;
  readonly key: string;
  readonly revision: number;
}

const byFoldedName = (left: StoredService, right: StoredService): number => {
  if (left.key !== right.key) {
    return left.key < right.key ? -1 : 1;
  }

  if (left.service.id === right.service.id) {
    return 0;
  }

  return left.service.id < right.service.id ? -1 : 1;
};

const byId = (left: Service, right: Service): number => {
  if (left.id === right.id) {
    return 0;
  }

  return left.id < right.id ? -1 : 1;
};

const afterCursor = (entry: StoredService, cursor: ServiceCursor): boolean =>
  entry.key > cursor.nameFolded ||
  (entry.key === cursor.nameFolded && entry.service.id > cursor.id);

export default class InMemoryServiceRepository implements ServiceRepository {
  private readonly _company: CompanyId;
  private readonly stored = new Map<string, StoredService>();

  constructor(companyId: string) {
    this._company = new CompanyId(companyId);
  }

  /** La compañía de esta instancia: el aislamiento en memoria es por repositorio. */
  get company(): CompanyId {
    return this._company;
  }
  /** Índice por categoría; `null` agrupa los servicios globales. */
  private readonly byCategory = new Map<string | null, Set<string>>();

  async findById(id: string): Promise<Service | null> {
    return this.stored.get(id)?.service ?? null;
  }

  async stateOf(id: string): Promise<ServiceState | null> {
    const entry = this.stored.get(id);

    return entry === undefined ? null : { service: entry.service, revision: entry.revision };
  }

  async findAll(): Promise<readonly Service[]> {
    return [...this.stored.values()].map((entry) => entry.service).toSorted(byId);
  }

  async insert(service: Service): Promise<void> {
    if (this.stored.has(service.id)) {
      throw new ServiceAlreadyExistsError(service.id);
    }

    this.write(service, 1);
  }

  async update(service: Service, expectedRevision: number): Promise<void> {
    const state = this.stored.get(service.id);

    if (state === undefined) {
      throw new ServiceNotFoundError(service.id);
    }

    if (state.revision !== expectedRevision) {
      throw new ServiceStaleError(service.id, expectedRevision);
    }

    this.write(service, state.revision + 1);
  }

  private write(service: Service, revision: number): void {
    const previous = this.stored.get(service.id);

    if (previous === undefined || previous.service.categoryId !== service.categoryId) {
      if (previous !== undefined) {
        this.detachCategory(service.id, previous.service.categoryId);
      }

      this.attachCategory(service.id, service.categoryId);
    }

    this.stored.set(service.id, { service, key: foldText(service.name), revision });
  }

  async remove(id: string): Promise<void> {
    const previous = this.stored.get(id);

    if (previous === undefined) {
      return;
    }

    this.detachCategory(id, previous.service.categoryId);
    this.stored.delete(id);
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    const folded = filter.text === undefined ? null : foldText(filter.text);
    const matches = this.candidatesOf(filter)
      .filter((entry) => folded === null || entry.key.includes(folded))
      .toSorted(byFoldedName);

    const cursor = filter.cursor;
    const remaining =
      cursor === undefined ? matches : matches.filter((entry) => afterCursor(entry, cursor));
    const window = remaining.slice(0, filter.limit + 1);
    const delivered = window.slice(0, filter.limit);
    const last = delivered[delivered.length - 1];

    return {
      items: delivered.map((entry) => entry.service),
      total: matches.length,
      nextCursor:
        window.length > filter.limit && last !== undefined
          ? encodeServiceCursor({ nameFolded: last.key, id: last.service.id })
          : null,
    };
  }

  private candidatesOf(filter: ServiceFilter): readonly StoredService[] {
    if (filter.categoryIds === undefined) {
      return [...this.stored.values()];
    }

    // Lista vacía sin `includeGlobal` no coincide con ninguno.
    const ids = new Set<string>();

    for (const categoryId of filter.categoryIds) {
      this.addMembers(ids, categoryId);
    }

    if (filter.includeGlobal === true) {
      this.addMembers(ids, null);
    }

    const entries: StoredService[] = [];

    for (const id of ids) {
      const entry = this.stored.get(id);

      if (entry !== undefined) {
        entries.push(entry);
      }
    }

    return entries;
  }

  private addMembers(ids: Set<string>, categoryId: string | null): void {
    const members = this.byCategory.get(categoryId);

    if (members === undefined) {
      return;
    }

    for (const id of members) {
      ids.add(id);
    }
  }

  private attachCategory(id: string, categoryId: string | null): void {
    const members = this.byCategory.get(categoryId);

    if (members === undefined) {
      this.byCategory.set(categoryId, new Set([id]));
      return;
    }

    members.add(id);
  }

  private detachCategory(id: string, categoryId: string | null): void {
    const members = this.byCategory.get(categoryId);

    if (members === undefined) {
      return;
    }

    members.delete(id);

    if (members.size === 0) {
      this.byCategory.delete(categoryId);
    }
  }
}
