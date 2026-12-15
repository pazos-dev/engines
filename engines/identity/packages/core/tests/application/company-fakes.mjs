import {
  Company,
  CompanyId,
  Membership,
  MembershipId,
  RoleId,
  Slug,
  UserId,
} from "../../dist/index.js";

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
export function createCompanyRepository(initial = [], { journal, settings = new Map() } = {}) {
  const byId = new Map(initial.map((company) => [company.id.value, company]));
  const settingsById = new Map(settings);
  const calls = {
    findById: 0,
    findBySlug: 0,
    findSettings: 0,
    insert: 0,
    update: 0,
    updateName: 0,
    updateSettings: 0,
  };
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
    async findSettings(companyId) {
      calls.findSettings += 1;
      note("company.findSettings");
      return settingsById.get(companyId.value) ?? null;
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
    /** Escribe solo el nombre, preservando slug, estado y settings como el adaptador. */
    async updateName(companyId, name) {
      calls.updateName += 1;
      note("company.updateName");
      const current = byId.get(companyId.value);

      if (current === undefined) {
        return;
      }

      byId.set(
        companyId.value,
        new Company({
          id: current.id,
          name,
          slug: current.slug,
          status: current.status,
        }),
      );
    },
    async updateSettings(companyId, nextSettings) {
      calls.updateSettings += 1;
      note("company.updateSettings");
      settingsById.set(companyId.value, nextSettings);
    },
    settingsOf: (value) =>
      settingsById.get(typeof value === "string" ? value : value.value) ?? null,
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
  const calls = {
    listByCompany: 0,
    listByUser: 0,
    findByCompanyAndUser: 0,
    existsByCompanyAndUser: 0,
    findById: 0,
    insert: 0,
    update: 0,
  };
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
    async listByUser(userId) {
      calls.listByUser += 1;
      note("membership.listByUser");
      return [...items.values()].filter((membership) => membership.userId.value === userId.value);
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
    async existsByCompanyAndUser(companyId, userId) {
      calls.existsByCompanyAndUser += 1;
      note("membership.existsByCompanyAndUser");
      return [...items.values()].some(
        (membership) =>
          membership.companyId.value === companyId.value &&
          membership.userId.value === userId.value,
      );
    },
    /** Una membresia por id **y** por compania: la de otro inquilino con el mismo id no existe (D35). */
    async findById(companyId, membershipId) {
      calls.findById += 1;
      note("membership.findById");
      const membership = items.get(membershipId.value);

      return membership !== undefined && membership.companyId.value === companyId.value
        ? membership
        : null;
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
 * Barrera de partes fijas: nadie sigue hasta que llegaron todas (L11).
 *
 * Es lo que permite tener dos operaciones de verdad en vuelo antes de que ninguna tome el bloqueo,
 * sin `sleep` y sin depender del reloj: la carrera se arma una vez y el resultado no cambia entre
 * corridas.
 */
export function createBarrier(parties) {
  let arrived = 0;
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });

  return {
    async wait() {
      arrived += 1;

      if (arrived === parties) {
        open();
      }

      await gate;
    },
  };
}

/**
 * Unidad de trabajo por compania en memoria (D16, D24).
 *
 * `runLocked` se serializa de verdad, con una cola FIFO por orden de llegada: es lo unico que hace
 * observable desde el core que el bloqueo de la compania existe. Con `barrier` las dos operaciones
 * llegan al bloqueo antes de que ninguna lo tome, asi que la cola —y no el azar del planificador—
 * decide quien pasa primero. Un caso de uso que cuente cupo o toque al owner fuera de `runLocked`
 * deja el `journal` sin el bloqueo y la prueba lo ve.
 */
export function createCompanyUnitOfWork({ journal, barrier } = {}) {
  const calls = { run: 0, runLocked: 0 };
  const locks = [];
  const waiting = [];
  let held = false;

  const acquire = () => {
    if (!held) {
      held = true;
      return Promise.resolve();
    }

    return new Promise((resolve) => waiting.push(resolve));
  };

  const release = () => {
    const next = waiting.shift();

    if (next === undefined) {
      held = false;
    } else {
      next();
    }
  };

  const runWork = async (work) => {
    calls.run += 1;
    journal?.push("unit-of-work:open");

    try {
      return await work();
    } finally {
      journal?.push("unit-of-work:close");
    }
  };

  return {
    calls,
    locks,
    async run(work) {
      return runWork(work);
    },
    async runWithLockedUser(_userId, work) {
      calls.withUserLock = (calls.withUserLock ?? 0) + 1;
      return runWork(work);
    },
    async runLocked(companyId, work) {
      calls.runLocked += 1;
      locks.push(companyId.value);
      await barrier?.wait();
      await acquire();
      journal?.push(`lock:${companyId.value}`);

      try {
        return await work();
      } finally {
        journal?.push(`unlock:${companyId.value}`);
        release();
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

/** Los roles entran por id opaco, nunca por nombre (D23): en las pruebas son strings y aca se envuelven. */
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
    roleIds: roleIds?.map((roleId) => new RoleId(roleId)),
  });
}
