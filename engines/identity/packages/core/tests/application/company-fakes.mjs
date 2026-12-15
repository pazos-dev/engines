import { Company, CompanyId, Membership, MembershipId, Slug, UserId } from "../../dist/index.js";

/**
 * Dobles funcionales de la tenencia (D9), aparte de `fakes.mjs` porque ese archivo ya esta en el
 * tope de lineas que mira el linter: son los mismos dobles, no otra tecnica.
 *
 * `journal` es opcional y compartido con la unidad de trabajo: con el se afirma el orden real de las
 * operaciones —bloqueo, lectura, escritura— y no solo cuantas veces se llamo a cada puerto.
 */

/**
 * Companias en memoria. El slug se comporta como el unico de D35: un alta con un slug ya usado
 * responde `slugTaken` en vez de reemplazar a la compania que lo tiene.
 */
export function createCompanyRepository(initial = [], { journal } = {}) {
  const byId = new Map(initial.map((company) => [company.id.value, company]));
  const calls = { findById: 0, findBySlug: 0, insert: 0, update: 0 };
  const note = (entry) => journal?.push(entry);

  return {
    calls,
    size: () => byId.size,
    all: () => [...byId.values()],
    byId: (value) => byId.get(typeof value === "string" ? value : value.value) ?? null,
    async findById(companyId) {
      calls.findById += 1;
      note("company.findById");
      return byId.get(companyId.value) ?? null;
    },
    async findBySlug(slug) {
      calls.findBySlug += 1;
      note("company.findBySlug");
      return [...byId.values()].find((company) => company.slug.value === slug.value) ?? null;
    },
    async insert(company) {
      calls.insert += 1;
      note("company.insert");
      const existing = [...byId.values()].find((known) => known.slug.value === company.slug.value);

      if (existing !== undefined) {
        return { status: "slugTaken", company: existing };
      }

      byId.set(company.id.value, company);
      return { status: "inserted" };
    },
    /** Reemplaza por id, como el adaptador: actualizar una compania que no esta no la crea. */
    async update(company) {
      calls.update += 1;
      note("company.update");

      if (!byId.has(company.id.value)) {
        return;
      }

      byId.set(company.id.value, company);
    },
  };
}

/**
 * Membresias en memoria, por id de membresia (el adaptador tambien reemplaza por id al actualizar).
 *
 * `findByCompanyAndUser` y `listByCompany` recorren la coleccion como una lectura indexada por
 * `(company_id, user_id)` (D35): dos membresias del mismo usuario en la misma compania contarian el
 * cupo dos veces y el invariante de L15 lo prohibe.
 */
export function createMembershipRepository(initial = [], { journal } = {}) {
  const items = new Map(initial.map((membership) => [membership.id.value, membership]));
  const calls = { listByCompany: 0, findByCompanyAndUser: 0, insert: 0, update: 0 };
  const note = (entry) => journal?.push(entry);

  return {
    calls,
    size: () => items.size,
    all: () => [...items.values()],
    byId: (value) => items.get(typeof value === "string" ? value : value.value) ?? null,
    async listByCompany(companyId) {
      calls.listByCompany += 1;
      note("membership.listByCompany");
      return [...items.values()].filter(
        (membership) => membership.companyId.value === companyId.value,
      );
    },
    async findByCompanyAndUser(companyId, userId) {
      calls.findByCompanyAndUser += 1;
      note("membership.findByCompanyAndUser");
      return (
        [...items.values()].find(
          (membership) =>
            membership.companyId.value === companyId.value &&
            membership.userId.value === userId.value,
        ) ?? null
      );
    },
    async insert(membership) {
      calls.insert += 1;
      note("membership.insert");
      const existing = [...items.values()].find(
        (known) =>
          known.companyId.value === membership.companyId.value &&
          known.userId.value === membership.userId.value,
      );

      if (existing !== undefined) {
        return { status: "alreadyExists", membership: existing };
      }

      items.set(membership.id.value, membership);
      return { status: "inserted" };
    },
    async update(membership) {
      calls.update += 1;
      note("membership.update");

      if (!items.has(membership.id.value)) {
        return;
      }

      items.set(membership.id.value, membership);
    },
  };
}

/**
 * Unidad de trabajo por compania en memoria (D16, D24).
 *
 * No bloquea nada, porque no hay concurrencia que serializar: lo que si hace es anotar con que
 * compania se pidio el bloqueo y en que orden corrieron las operaciones, que es lo unico observable
 * del puerto desde el core. Un caso de uso que cuente cupo o toque al owner fuera de `runLocked`
 * deja el `journal` sin el bloqueo y la prueba lo ve.
 */
export function createCompanyUnitOfWork({ journal } = {}) {
  const calls = { run: 0, runLocked: 0 };
  const locks = [];

  return {
    calls,
    locks,
    async run(work) {
      calls.run += 1;
      journal?.push("unit-of-work:open");

      try {
        return await work();
      } finally {
        journal?.push("unit-of-work:close");
      }
    },
    async runLocked(companyId, work) {
      calls.runLocked += 1;
      locks.push(companyId.value);
      journal?.push(`lock:${companyId.value}`);

      try {
        return await work();
      } finally {
        journal?.push(`unlock:${companyId.value}`);
      }
    },
  };
}

/** Companias armadas por el dominio: el slug, si no se dice, sale del nombre como en el alta. */
export function buildCompany({ id = "company-1", name = "Acme", slug, status } = {}) {
  return new Company({
    id: new CompanyId(id),
    name,
    slug: slug === undefined ? Slug.fromName(name) : new Slug(slug),
    status,
  });
}

export function buildMembership({
  id = "membership-1",
  companyId = "company-1",
  userId = "user-1",
  status,
  roleIds,
} = {}) {
  return new Membership({
    id: new MembershipId(id),
    companyId: new CompanyId(companyId),
    userId: new UserId(userId),
    status,
    roleIds,
  });
}
