import { Company } from "../../domain/company/index.js";
import { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId, Slug, UserId } from "../../domain/shared/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdGenerator, IdentityEvent } from "../shared/index.js";
import { CompanyManagementError } from "./errors.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** Lo que pide el host para dar de alta una compania y a su primer owner. */
export interface CreateCompanyInput {
  readonly name: string;
  /**
   * El slug es la parte de la url que eligen los humanos (S11). Ausente se deriva del nombre con
   * `Slug.fromName`; presente se respeta tal cual, y presente pero invalido —texto en blanco, `null`—
   * es un error en vez de un motivo para derivarlo (L13).
   */
  readonly slug?: string;
  /** El usuario que crea la compania y queda como su primer owner (S5, S18). */
  readonly ownerUserId: string;
  /**
   * El rol `owner` de esta compania, ya resuelto y guardado por el host.
   *
   * El motor no reconoce roles por nombre (D23): `owner` es una fila con un id opaco, y comparar por
   * la palabra "owner" es justo lo que la guarda anti-escalada prohibe. Quien compone llama sabe que
   * rol es; aca entra como identificador.
   */
  readonly ownerRoleId: string;
}

/**
 * Lo que devuelve el alta: la compania y la membresia con la que nacio.
 *
 * Objeto propio y no dos entidades sueltas, para que los eventos de T13 (`CompanyCreated`,
 * `MemberJoined`) entren sin cambiar la firma del caso de uso ni la de quien lo llama.
 */
export interface CreateCompanyResult {
  readonly company: Company;
  readonly membership: Membership;
  /**
   * `CompanyCreated` y `MemberJoined`, en ese orden: son un solo hecho —la compania nace con su primer
   * owner— y las dos filas se escribieron en la misma unidad de trabajo (D22, D36).
   */
  readonly events: readonly IdentityEvent[];
}

/**
 * Alta de una compania con su primer owner (S5, S18, D22).
 *
 * El `Clock` del host entra por parametro desde T13: los dos eventos que devuelve —`CompanyCreated` y
 * `MemberJoined`— llevan el instante del hecho, y el core no lee el reloj (L20).
 *
 * No hay contenedor de inyeccion (D7): los puertos entran por parametro y los compone el host. El
 * orden es el de la seguridad y el de no escribir de gusto:
 *
 * 1. El slug se resuelve primero: ausente se deriva del nombre con `Slug.fromName`, presente se valida
 *    tal cual (L13). Un nombre que no puede producir un slug —en blanco, o sin una sola letra— no
 *    puede producir una url, asi que muere aca con el error del slug y no llega a ningun puerto. El
 *    nombre tambien se valida en el agregado, que es el que impone su forma y su largo (D15).
 * 2. Despues el resto de la entrada: el `UserId` del owner y el `RoleId` que el host resolvio.
 * 3. Se pregunta si el slug ya tiene dueno. Esta consulta no es la garantia —la garantia es el unico de
 *    D35— pero evita escribir para nada.
 * 4. Las dos escrituras van **en una sola unidad de trabajo** (D22): la compania y su primer owner son
 *    un hecho, no dos. Un corte en el medio dejaria una compania sin owner, que es justo lo que los
 *    invariantes de S18 prohiben. Es `run` y no `runLocked` porque la fila todavia no existe: no hay
 *    nada que bloquear, y el unico del slug es lo que serializa dos altas simultaneas.
 * 5. La membresia se escribe **despues** de la compania: la clave foranea compuesta de D35 apunta a una
 *    fila que tiene que existir.
 *
 * El primer owner entra `active` y con el rol que el host mando, no con un rol que el motor invente: el
 * motor no conoce roles base (D17) ni los nombra (D23).
 *
 * Lo que este caso de uso **no** hace: no lee el usuario, no valida que el rol exista y no cuenta cupo.
 * El usuario y el rol son del host, que los resuelve antes de llamar; las claves foraneas de D35 son la
 * red. El cupo no se cuenta en el alta del primer owner por la misma razon que no se cuenta en un
 * plan: el primer owner es la compania misma, y quien contrata el plan es el host (D5, D18).
 */
export class CreateCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    memberships: MembershipRepository,
    unitOfWork: CompanyUnitOfWork,
    ids: IdGenerator,
    clock: Clock,
    input: CreateCompanyInput,
  ): Promise<CreateCompanyResult> {
    const slug = input.slug === undefined ? Slug.fromName(input.name) : new Slug(input.slug);
    const ownerUserId = new UserId(input.ownerUserId);
    const ownerRoleId = new RoleId(input.ownerRoleId);

    // El estado va explicito: el alta crea companias activas y no deja que el default del agregado
    // decida por la capa de aplicacion.
    const company = new Company({
      id: new CompanyId(ids.newId()),
      name: input.name,
      slug,
      status: "active",
    });

    if ((await companies.findBySlug(slug)) !== null) {
      throw CompanyManagementError.slugTaken(slug);
    }

    return unitOfWork.run(async () => {
      const now = clock.now();
      const insertion = await companies.insert(company);

      if (insertion.status === "slugTaken") {
        throw CompanyManagementError.slugTaken(slug);
      }

      const membership = new Membership({
        id: new MembershipId(ids.newId()),
        companyId: company.id,
        userId: ownerUserId,
        status: "active",
        roleIds: [ownerRoleId],
      });

      await memberships.insert(membership);

      return {
        company,
        membership,
        events: IdentityEvents.of(
          IdentityEvents.companyCreated({
            companyId: company.id.value,
            occurredAt: now.getTime(),
          }),
          IdentityEvents.memberJoined({
            companyId: company.id.value,
            membershipId: membership.id.value,
            userId: membership.userId.value,
            occurredAt: now.getTime(),
          }),
        ),
      };
    });
  }
}
