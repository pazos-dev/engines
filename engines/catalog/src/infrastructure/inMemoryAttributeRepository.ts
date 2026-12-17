import type Attribute from "../core/domain/attribute/attribute.js";
import type AttributeRepository from "../core/domain/attribute/attributeRepository.js";
import CompanyId from "../core/domain/shared/companyId.js";

/** Guarda los atributos en memoria: sirve para probar el motor sin base de datos. */
export default class InMemoryAttributeRepository implements AttributeRepository {
  private readonly _company: CompanyId;
  private readonly stored = new Map<string, Attribute>();

  constructor(companyId: string) {
    this._company = new CompanyId(companyId);
  }

  /** La compañía de esta instancia: el aislamiento en memoria es por repositorio. */
  get company(): CompanyId {
    return this._company;
  }

  async findById(id: string): Promise<Attribute | null> {
    return this.stored.get(id) ?? null;
  }

  async findAll(): Promise<readonly Attribute[]> {
    return [...this.stored.values()];
  }

  async save(attribute: Attribute): Promise<void> {
    this.stored.set(attribute.id, attribute);
  }

  async remove(id: string): Promise<void> {
    this.stored.delete(id);
  }
}
