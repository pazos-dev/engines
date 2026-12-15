# Motor de identidad, tenencia y autorización

Documento de la feature. Vive dentro del motor, no en la raíz del monorepo. `engines/identity/` es un
motor propio, como `inventory`, `contability` y `catalog`: core embebible + adaptador postgres.
Usuarios, credenciales, sesiones, desafíos, invitaciones, compañías, membresías, roles, permisos,
configuraciones y auditoría de seguridad. Planes, cobranza y entitlements quedan fuera del motor.

Estado: **diseño cerrado y plan escrito. Cero código.**

## Cómo retomar

1. Leer este documento completo hasta `## Log`. Las decisiones (D1–D43) están cerradas: si una tarea
   choca con una, se pregunta, no se re-decide en silencio.
2. Arrancar por **T1** y avanzar en el orden del `## Tasks`. Cada tarea es un commit revisable de unos
   400 líneas; los tests y la documentación van con el comportamiento, no en un commit aparte.
3. Antes de proponer un cambio, leer `AGENTS.md` de este motor: tiene las reglas que no se relajan
   (secretos bearer, bloqueo por compañía, invariantes del owner, anti-escalada) y la forma del código.
4. Gates desde la raíz del monorepo: `pnpm check`, `pnpm lint`, `pnpm format:check`.
   Para este motor solo: `pnpm -r --filter "@pazos-dev/identity-*" run test`.
5. **Abierto (D13), números, no arquitectura**: TTL de sesión, ventana de rotación, parámetros de scrypt
   (N, r, p), TTL de invitación y de challenge, política exacta de lockout. Se fijan al implementar la
   tarea que los usa.
6. Si hay que achicar el primer entregable, lo único diferible sin bloquear el resto es **T9**
   (verificación de correo y recuperación de contraseña).

## Specs

- **S1** — Motor de identidad completo, con login, refresh y revocación:
  > "Motor identity completo: login, refresh, revocación" — descripcion elegida: "Credenciales, hashing,
  > sesiones con expiración y rotación como dominio. Es el motor más grande de los tres."

- **S2** — Multi-compañía N:M desde el dia uno, con una compania activa por sesion:
  > "Sí, N:M desde el día uno, con una activa por sesión" — descripcion elegida: "Membership N:M; la
  > sesión fija la compañía activa. Cubre estudio contable sin migración futura."

- **S3** — El gate de plan vive en el borde; los motores no conocen planes ni usuarios:
  > "En el borde (host/API), los motores no saben nada" — descripcion elegida: "El host resuelve
  > identidad + membership + plan y recién ahí llama al motor. Sin acoplamiento."

- **S4** — Sin proveedor de pagos por ahora; se decide el modelo, no el proveedor:
  > "Ninguno todavía: decidimos el modelo, no el proveedor" — descripcion elegida: "Definimos
  > entitlements y estados de suscripción ahora; el proveedor entra después."

- **S5** — Alta de usuarios por las dos vias:
  > "Ambas vías" — descripcion elegida: "Las dos vías coexisten: registro público que crea compañía, más
  > invitación a compañías existentes."

- **S6** — Roles y permisos granulares:
  > "Roles + permisos granulares" — descripcion elegida: "Roles fijos ahora, tabla de permisos
  > granulares después. No lo recomiendo en la primera versión."

- **S7** — Una sola sesion activa por usuario:
  > "Una sola sesión activa" — descripcion elegida: "El login invalida la sesión anterior. Más simple de
  > razonar, molesto para el usuario."

- **S8** — Password hasheada con scrypt de `node:crypto`, sin dependencia nueva:
  > "scrypt de node:crypto" — descripcion elegida: "Viene en Node 24, sin dependencias nuevas.
  > Parámetros calibrables y memoria dura. Mi recomendación."

- **S9** — El motor no administra conexiones ni exporta singletons; una instancia por proceso se resuelve
  en la composicion del host:
  > "no crear multiples conecciones con patron singleton"

- **S10** — El plan pagado define cupo de usuarios y modulos a los que se tiene acceso:
  > "se paga y tiene planes de cuantos usuarios puede tener y a qque moduloa tiene. acceso"

- **S11** — La compania se edita: nombre, tema, colores y demas configuracion propia, guardada como JSON:
  > "company debe tener para que se edite cosas como el nombre de la compañia el thema colores etc eso es
  > mejor en un jbjson"

- **S12** — El usuario tambien tiene configuraciones propias:
  > "la igual que el usuario tener configuraciones propias"

- **S13** — Roles y permisos granulares se crean y se eliminan:
  > "se debe poder crear roles y permisos granulares asi como crear y eliminar"

- **S14** — El plan tambien habilita o no la edicion de la compania:
  > "si paga la volpañia el plan en cuestion por ejemplo dice cantidad de usuarios que puede tener
  > posibildad de edicion"

- **S15** — Ocupan cupo los miembros activos **y** las invitaciones pendientes:
  > "Activos + invitaciones pendientes cuentan" — descripcion elegida: "Una invitación enviada ocupa
  > lugar desde el momento en que se emite, para que no se acepte más gente de la que pagó."

- **S16** — Un rol con miembros no se borra; primero se reasigna:
  > "Bloquear hasta reasignar" — descripcion elegida: "El borrado falla con un error claro que dice
  > cuántos miembros lo usan. El owner reasigna y vuelve a intentar."

- **S17** — Catalogo de permisos fijo en codigo, con permisos desactivables por compania:
  > "Fijo en código, pero la compañía puede desactivar permisos" — descripcion elegida: "La compañía
  > puede desactivar permisos de su propio catálogo (subconjunto del código, nunca claves nuevas). Útil
  > para ocultar funciones."

- **S18** — Una compania puede tener varios owners, con al menos uno activo:
  > "Múltiples owners, mínimo uno activo" — descripcion elegida: "Varios owners por compañía, siempre al
  > menos uno activo. Transferencia explícita."

- **S19** — Una membresia puede tener varios roles a la vez:
  > "Múltiples roles por membresía" — descripcion elegida: "Tabla `membership_role`. Permisos efectivos
  > = unión de sus roles, menos los desactivados."

- **S20** — Una membresia suspendida sigue ocupando cupo:
  > "La suspensión ocupa cupo" — descripcion elegida: "Suspender no libera cupo; solo la baja definitiva
  > lo hace. Evita usar suspensiones para esquivar el límite."

- **S21** — Se mantiene scrypt, con la puerta abierta a Argon2id:
  > "Seguir con scrypt y dejar la puerta abierta" — descripcion elegida: "Se mantiene lo ya decidido. La
  > columna `algorithm` + el puerto permiten migrar a Argon2id después, re-hasheando en el próximo
  > login."

## Tasks

- **T1** · S1 · inline · `feat(identity): scaffold identity core package` — `engines/identity/` con
  `AGENTS.md` + `README.md`, `packages/core` (package.json, tsconfig, tsconfig.build,
  `scripts/run-tests.mjs`, barriles) y `tests/public-api.test.mjs`.
- **T2** · S1, S2 · inline · `feat(identity): add user and company domain with lifecycle states` —
  value objects (`UserId`, `CompanyId`, `Email` normalizado, `Slug`), `DomainError` base, errores por
  agregado, `User` y `Company` con estados y transiciones permitidas.
- **T3** · S2, S6, S18, S19, S20 · inline · `feat(identity): add membership, role and owner invariants`
  — `Membership` (estados, cupo), `membership_role`, `Role` (sistema vs propio), invariantes del owner
  (mínimo uno activo, último no abandona, admin no degrada, transferencia) y resolución de permisos
  efectivos como unión de roles.
- **T4** · S17 · inline · `feat(identity): add host-registered permission catalog` — registro de
  permisos provisto por el host, validado al construir (`disableable`, `replaces`, unicidad de clave),
  con retiro de claves y migración de asignaciones.
- **T5** · S5, S15 · inline · `feat(identity): add invitation domain` — `Invitation` con token opaco
  hasheado, expiración, estados y la regla de que aceptar no consume plaza nueva.
- **T6** · S11, S12 · inline · `feat(identity): add validated company and user settings` —
  `CompanySettings` y `UserSettings` como value objects cerrados con tope de tamaño, `schemaVersion` y
  claves desconocidas rechazadas.
- **T7** · S1, S7, S8, S21 · inline · `feat(identity): add credential, session and challenge domain` —
  `Credential` (hash + `algorithm`), `Session` (token hasheado, expiración, compañía activa, revocación,
  sesión única) y `IdentityChallenge` (verificación de email y reset, un solo uso).
- **T8** · S1, S7, S8 · inline · `feat(identity): add identity and session use cases` — puertos
  (`UserRepository`, `CredentialRepository`, `SessionRepository`, `PasswordHasher`, `TokenGenerator`,
  `SeatLimitReader`, `AuditWriter`, `IdGenerator`, `Clock`), `register`, `login`, `logout`, `refresh`,
  `validateSession`, `changePassword`, `revokeSession`, `revokeAllSessions`, `listSessions`.
- **T9** · S1, S8 · worker (paralelo con T10, T11) · `feat(identity): add email verification and
  password reset` — `verifyEmail`, `requestPasswordReset`, `resetPassword` sobre `IdentityChallenge`;
  cambio y reset revocan todas las sesiones; el correo lo manda el host.
- **T10** · S2, S5, S6, S16, S18, S20 · worker (paralelo con T9, T11) · `feat(identity): add company,
  membership and ownership use cases` — `createCompany` atómica con su primer owner, `suspendCompany`,
  `archiveCompany`, `addMember`, `suspendMember`, `removeMember`, `leaveCompany`, `transferOwnership`,
  `changeActiveCompany`, con bloqueo por compañía.
- **T11** · S6, S13, S17 · worker (paralelo con T9, T10) · `feat(identity): add authorization service and
  role use cases` — `can`, `require` (`AuthorizationError`), guarda anti-escalada, CRUD de roles con
  bloqueo por uso, `assignRole`, `revokeRole`, `getEffectivePermissions`,
  `disablePermission`/`enablePermission` y `syncPermissions`.
- **T12** · S5, S15 · inline · `feat(identity): add invitation use cases with seat lock` —
  `inviteMember` (dos caminos: usuario nuevo vs membership nueva), `resendInvitation`,
  `revokeInvitation`, `acceptInvitation`; cupo bajo `SELECT FOR UPDATE` y `maxUsers` leído después del
  bloqueo.
- **T13** · S1, S2 · inline · `feat(identity): add domain events and audit port` — eventos como dato
  devuelto por el caso de uso (`UserRegistered`, `CompanyCreated`, `MemberInvited`, `MemberJoined`,
  `MemberRemoved`, `RoleAssigned`, `RolePermissionsChanged`, `CompanySuspended`, `SessionRevoked`,
  `OwnershipTransferred`) y puerto `AuditWriter`.
- **T14** · S1–S21 · worker · `feat(identity): add postgres adapter with composite keys and row locks` —
  DDL con claves foráneas compuestas por `company_id`, únicos por tabla, bloqueo por compañía,
  repositorios, `syncPermissions` idempotente y `IDENTITY_TEST_DATABASE_URL`.
- **T15** · S1, S2, S7, S10, S15, S16, S17, S18, S19, S20 · inline · `test(identity): cover concurrency,
  tenant isolation and privilege escalation` — cupo bajo concurrencia real, dos owners intentando
  eliminarse a la vez, membresía de A con rol de B rechazada por la base, escalada de privilegios
  bloqueada, permiso desactivado que niega aunque el rol lo tenga, aceptación sin consumir plaza,
  suspensión que no libera cupo, sesión única, expiración, revocación y reset que revoca sesiones.
- **T16** · S3, S4, S10, S14 · inline · `docs(identity): record tenancy, plan and billing boundaries` —
  ADR: membership N:M, composición `autorización AND entitlement` en el backend, `Plan`/`CompanyPlan`/
  entitlements, flag de edición de compañía y la consecuencia pendiente (`company_id` en los otros tres
  motores).
- **T17** · S1 · inline · `chore(identity): wire CI env and publish tag` — `IDENTITY_TEST_DATABASE_URL`
  en `.github/workflows/check.yml`, prefijo `identity-core-v*` en `publish.yml` y su opción en
  `workflow_dispatch`.
- **T18** · S1–S21 · — · cierre: `pnpm check`, `pnpm lint`, `pnpm format:check` verdes y revisión nativa
  del candidato.

## Log

- **L1** — Pedido original, textual:
  > "bien tenemos aqui diferentes paquetes de motores vamos hacer uno ahora para que sea session es
  > elnque maneja una sola session y envia para no crear multiples conecciones con patron singleton.
  > pero antes una duda. eso estaria bien hacwr un motor para ello uqe solo sea sesion o hacer ya el
  > motor uqe maneje todo lo que es usuario de login. o se le deja a la infraestructura que este
  > implementando los lotres"

- **L2** — Segunda duda, textual:
  > "tor identity completo pero antes de pasar a eso hay tengo otra duda. que relacionntiene eso con
  > multicompañia y como puedo hacer para tener pagos y en dependencia de los que se pague twner acceso
  > a una ocsa u otra o ya eso no le toca a los motres es a infraestructura donde los utilice"

- **L3** — «aun no escribas codigo solo.planeamos»

- **L4** — «guarda las decisiones no i.i.plementes nada uan tengo preguntas. y para eso es un repo nuebo
  en el mono repo»

- **L5** — Requisitos de planes, configuraciones y roles, textual:
  > "1 la estrategia seria se paga y tiene planaes de cuantos usuarios puede tener y a qque moduloa
  > tiene. acceso. tmabien la.posibiñidad de edicion con respecto a la colpañia asi que company debe
  > tener para que se edite cosas como el nombre de la compañia el thema colores etc eso es mejor en un
  > jbjson. la igual que el usuario tener configuraciones propias. se debe poder crear roles y permisos
  > granulares asi como crear y eleiminar. si paga la volpañia el plan en cuestion por ejemplo dice
  > cantidad de usuarios que puede tener posibildad de edicion"

- **L6** — Revision tecnica externa pegada por el humano. Veredicto textual:
  > "El plan original tiene una buena base. No lo descartaría ni cambiaría su arquitectura general. Los
  > tres cambios que considero imprescindibles antes de comenzar son: Primero: garantizar que ninguna
  > compañía pueda quedarse sin propietario ni sufrir una escalada de privilegios. Segundo: resolver
  > correctamente la concurrencia y el aislamiento multiempresa desde PostgreSQL. Tercero: hacer que el
  > catálogo de permisos sea extensible desde el host y que la autorización tenga un contrato
  > centralizado."

  Requisitos adicionales que enumera, textuales: "Definir invariantes del owner" (Crítica), "Decidir
  membresías con múltiples roles" (Alta), "Registro extensible de permisos" (Alta), "Definir estados y
  transiciones de entidades" (Alta), "Servicio centralizado de autorización" (Crítica), "Bloqueos
  transaccionales por compañía" (Crítica), "Restricciones de aislamiento multiempresa" (Crítica),
  "Verificación de correo y recuperación de contraseña" (Alta), "Revocación de sesiones y permisos"
  (Crítica), "Auditoría mediante puerto" (Alta), "Eventos de dominio" (Alta), "Pruebas de concurrencia y
  escalada de privilegios" (Crítica), "Migraciones y compatibilidad entre versiones" (Alta),
  "Idempotencia de operaciones sensibles" (Alta).

  Fuera de alcance segun la revision, textual: "Microservicios de autenticación independientes",
  "Redis obligatorio", "Kafka o RabbitMQ", "Herencia de roles", "ABAC (permisos basados en atributos)",
  "Permisos individuales por usuario fuera de los roles", "SSO empresarial, OAuth y autenticación
  multifactor", "Un lenguaje propio para definir políticas de autorización".

- **D1** — Un motor `session` aparte se descarta. Sesion sin usuario no decide nada, y un motor no puede
  importar el paquete de otro motor: identidad y sesion son el mismo contexto.
- **D2** — El singleton se descarta como mecanismo del motor (S9). "Una sola conexion" es trabajo del
  `Pool` del adaptador; el core es stateless y recibe `actorId`/`companyId` opacos. La instancia unica se
  arma en el composition root del host.
- **D3** — Tenencia no es contexto aparte (S2): `Company` + `Membership` viven en `identity`. El vinculo
  es el membership, nunca un `companyId` en `User`.
- **D4** — Autorizacion (rol/permiso) y entitlement (plan pagado) son chequeos distintos y se componen en
  el backend: `puede = permiso AND entitlement`. Ocultar un boton no es una medida de seguridad.
- **D5** — Cobranza no entra en este repo (S3, S4). Se documenta el modelo
  (`trial | active | past_due | canceled` + entitlements por compañía) y el host lo proyecta desde los
  webhooks cuando exista proveedor.
- **D6** — Fuera de alcance, anotado: `company_id` en `inventory`, `contability` y `catalog`. Identidad
  es aditiva; el scoping multi-empresa no, y merece su propia feature y sus migraciones. `inventory` ya
  tiene `CompanyId` opaco y RLS; `contability` declara la identidad como del anfitrion
  (`docs/specs/ledger.md:41`).
- **D7** — Forma del motor copiada de `inventory/packages/core`: `domain/`, `application/`,
  `application/shared/errors`, un barril por carpeta, kebab-case, ids como
  `class XId { readonly value: string }`. Sin contenedor de inyeccion: casos de uso con metodos estaticos
  que reciben los puertos, composicion en el host. Catálogo descartado como referencia.
- **D8** — Errores con el estilo del estándar: `DomainError` → `ApplicationError` → `<Agregado>Error` con
  constructores nombrados.
- **D9** — Sin subpath `./contracts` ni adaptador en memoria en la primera versión. Los fakes viven en
  `tests/`.
- **D10** — Version `0.0.0` en el package.json del core (marcador de "no publicado").
- **D11** — Esquema estilo `contability/packages/adapter-postgres` (`schema/NNN-topic.sql` +
  `createSchema`). Las tablas de identidad no son tenant-scoped por sí mismas; el aislamiento se resuelve
  por claves compuestas con `company_id`, no por RLS.
- **D12** — Tests con `node:test` sobre `dist/`, `scripts/run-tests.mjs` y `public-api.test.mjs` con la
  lista exacta de simbolos. Sin mocks: fakes funcionales de los puertos.
- **D13** — Quedan abiertos para cuando se autorice implementar: TTL de sesion, ventana de rotacion,
  parametros de scrypt (N, r, p), TTL de invitacion y de challenge, y politica exacta de bloqueo por
  intentos.
- **D14** — Settings como `jsonb` **validado**, no como blob: `CompanySettings` y `UserSettings` son
  value objects cerrados (campos conocidos, hex validado, claves desconocidas rechazadas, tope 4 KB,
  `schemaVersion`). Un jsonb abierto es dato persistido sin validar: riesgo 1.
- **D15** — `name` de la compañía no va en el jsonb: es columna propia con su regla. El jsonb guarda lo
  presentacional (tema, colores, locale, logo).
- **D16** — El cupo no se chequea en el borde antes de llamar. Correccion sobre la version anterior: la
  transaccion sola no serializa. Toda mutacion que cambie el cupo (invitar, aceptar, suspender, dar de
  baja, reactivar) toma primero `SELECT id FROM company WHERE id = $1 FOR UPDATE`, y **despues** lee
  `maxUsers` desde el puerto `SeatLimitReader` y cuenta. El mismo bloqueo serializa los cambios de
  ownership.
- **D17** — Un solo mecanismo de autorización: el catalogo de permisos (ver D28), `role` como fila por
  compañía y `role_permission` con sus claves. Roles base (`owner`, `admin`, `member`, `accountant`)
  sembrados `isSystem`, no borrables. Permiso inexistente se rechaza al crear o editar el rol.
- **D18** — Forma del plan en el host: `Plan { planKey, maxUsers, features, limits }` y
  `CompanyPlan { companyId, planKey, status, currentPeriodEnd, seats }`. Modulos y el flag
  `company.branding.edit` son `features`; al motor solo cruza `maxUsers` por el puerto de D16.
- **D19** — `Invitation` es agregado propio (token opaco hasheado, expiración, estados
  `pending | accepted | revoked | expired`). Cupo efectivo = membresías activas + suspendidas +
  invitaciones pendientes (ver D26). Revocar o vencer libera lugar.
- **D20** — Borrar un rol con miembros falla con un error que dice cuántos lo usan. Sin reasignación
  automática: un cambio de permisos silencioso es peor que un error claro.
- **D21** — Los permisos se desactivan por compañía (`company_disabled_permission`), no se borran;
  habilitar restaura sin perder asignaciones. Los permisos `disableable: false`
  (`identity.role.manage`, `identity.company.settings.write`) no se pueden desactivar para no dejar a la
  compañía sin forma de revertirlo.
- **D22** — Invariantes del owner (S18): varios owners permitidos, siempre al menos uno **activo**; el
  último no puede abandonar ni ser degradado; un `admin` no puede degradar ni quitar a un owner; la
  transferencia es un caso de uso explícito; crear compañía + primer owner es una sola transacción.
- **D23** — Guarda anti-escalada: nadie asigna un rol ni modifica un rol cuyos permisos excedan los
  propios. Se compara el conjunto de permisos efectivos, no el nombre del rol. Sin esto, un `admin` se
  auto-promueve a `owner` en dos pasos.
- **D24** — Bucket de concurrencia por compañía (D16): `SELECT ... FOR UPDATE` sobre `company`
  serializa cupo y ownership. Dos owners eliminándose mutuamente es el mismo problema y la misma
  solución.
- **D25** — Aceptar una invitación no consume plaza nueva: convierte una reservada en activa, así que el
  total no cambia y el invariante no se rompe. Si el plan se redujo y la compañía quedó por encima del
  cupo, se aceptan las invitaciones ya emitidas (se pagaron al emitirse) y se bloquean las nuevas; el
  excedente se reporta en `seatUsage`.
- **D26** — Suspender una membresía no libera cupo (S20); solo la baja definitiva lo hace. Suspender un
  usuario globalmente es distinto de suspender su membresía en una compañía: `Luis` puede seguir
  entrando a la otra.
- **D27** — Múltiples roles por membresía (S19) con tabla `membership_role`. Permisos efectivos = unión
  de los roles ∩ catálogo habilitado por la compañía.
- **D28** — Catálogo extensible desde el host (corrige D17): `createIdentityEngine({ permissions })`
  recibe el registro completo (`identityPermissions`, `inventoryPermissions`, ...). El motor no conoce
  claves de negocio. El registro se valida al construir (claves únicas, forma, `disableable`) y se
  sincroniza a la tabla `permission` de forma idempotente al arrancar. Clave removida → queda `retired`:
  sus asignaciones se conservan pero no conceden nada y no se pueden asignar de nuevo. Renombre → el
  registro declara `replaces` y la sincronización migra las asignaciones en la misma transacción.
- **D29** — Autorización centralizada: `can()` devuelve booleano, `require()` lanza `AuthorizationError`
  con el permiso faltante. Es contrato del core, consumido por el host; el guard de ruta HTTP no entra al
  core.
- **D30** — Ciclo de vida con transiciones explícitas: `User` `active | suspended | deleted`; `Company`
  `active | suspended | archived`; `Membership` `active | suspended | removed`;
  `Invitation` `pending | accepted | revoked | expired`. Toda transición no listada es un error de
  dominio, no un `if` suelto.
- **D31** — `IdentityChallenge` para verificación de correo y recuperación de contraseña: token hasheado,
  propósito (`verify_email | reset_password`), expiración, consumo único. Compartir tabla, no lógica.
- **D32** — El core no envía correos: emite el evento y devuelve el token al host, que decide el
  transporte. Un `Mailer` dentro del motor lo ataría a SMTP.
- **D33** — Cambio de contraseña, reset y baja de usuario revocan todas las sesiones del usuario. No
  estaba y es obligatorio.
- **D34** — Fuerza bruta: contador de intentos fallidos y `locked_until` con retroceso progresivo por
  credencial; el límite por IP y por ruta es del borde. La comparación de tokens y hashes es de tiempo
  constante.
- **D35** — Aislamiento en la base, no solo en el código: claves foráneas compuestas con `company_id`
  (`membership_role` apuntando a `(company_id, membership_id)` y `(company_id, role_id)`), y únicos
  `membership(company_id, user_id)`, `role(company_id, nombre_normalizado)`,
  `membership_role(membership_id, role_id)`, `role_permission(role_id, permission_key)`,
  `company_disabled_permission(company_id, permission_key)`, `user(email_normalizado)`. RLS queda como
  defensa adicional para después.
- **D36** — Eventos de dominio como dato devuelto por el caso de uso, sin bus ni broker. Outbox
  transaccional queda fuera hasta que exista un consumidor que exija entrega garantizada.
- **D37** — Auditoría de seguridad con puerto propio de `identity` (`AuditWriter`) y tabla
  `security_audit` (actor, compañía, acción, recurso, fecha, cambios relevantes; nunca secretos).
  Compartir el mecanismo con los otros motores es una decisión de kernel aparte: acá un motor no importa
  el paquete de otro.
- **D38** — scrypt hoy (S21) con `Credential.algorithm`: Argon2id entra después como implementación nueva
  del mismo puerto, re-hasheando en el próximo login. La migración es una columna, no una reescritura.
- **D39** — Token opaco con estado en servidor, sin JWT y sin claims de permisos: revocar es borrar la
  fila. El problema de "el permiso sigue vivo hasta que expire el token" no existe por diseño.
- **D40** — Colisión de email al invitar: si el email existe, la invitación crea membership (no usuario);
  si no existe, crea usuario sin verificar + challenge. Se resuelve al aceptar, no al invitar.
- **D41** — Baja de usuario = anonimización del email y conservación del historial de membresías. Nunca
  `DELETE` en cascada sobre la identidad de alguien que operó.
- **D42** — Migraciones y compatibilidad: DDL versionado por archivo, `schemaVersion` en los jsonb y en la
  tabla de esquema; el adaptador soporta una versión atrás y `syncPermissions` corre al arrancar de forma
  idempotente.
- **D43** — Idempotencia en operaciones sensibles (`inviteMember`, `acceptInvitation`,
  `transferOwnership`, `revokeSession`) mediante clave de idempotencia provista por el host, para que un
  reintento del borde no duplique invitaciones ni transferencias.

Tablas (12 + auditoría): `user`, `credential`, `session`, `company`, `membership`, `membership_role`,
`role`, `role_permission`, `permission`, `company_disabled_permission`, `invitation`,
`identity_challenge`, `security_audit`.

- **L7** (2026-12-12, T1 ejecutada en la rama `feat/identity-core`): el paquete existe y verifica.
  `7113703` trae el plan y la convención del motor — 696 líneas de documento en un solo commit, así que ese
  slice se aparta del objetivo de ~400: es prosa ya escrita y revisada, no comportamiento nuevo. `cb76f84`
  trae el scaffold: `@pazos-dev/identity-core` en `0.0.0` sin subpath `./contracts` (D9), el par
  `tsconfig.json` + `tsconfig.build.json` copiado de `inventory/packages/core`, `scripts/run-tests.mjs`,
  `LICENSE`, README del paquete, los barriles `src/index.ts` → `domain/index.ts` →
  `domain/shared/index.ts` y dos pruebas (`public-api.test.mjs` y el contrato de `DomainError`).
- **L8** (2026-12-12, desvío registrado en T1): `DomainError` se adelantó de T2 a T1. Un scaffold sin
  símbolos no existe: el linter rechaza el archivo vacío (`unicorn/no-empty-file`) y el `export {}` que lo
  haría módulo (`unicorn/require-module-specifiers`), y apagar la regla para que pase es debilitar el gate.
  La base de errores (D8) es el símbolo real más chico y todo error posterior la extiende; el resto de T2
  —objetos de valor, errores por agregado, `User` y `Company` con estados— sigue en T2. API pública hoy:
  `["DomainError"]`. Gate verificado: `pnpm check` exit 0 (identity-core 3 pruebas), `pnpm lint` exit 0,
  `pnpm format:check` exit 0.
- **L9** (2026-12-12, huecos abiertos, sin decidir): `docs/engineering-standard.md:13-15` no tiene fila para
  `identity` en el paso obligatorio por la ingeniería pragmática del motor —se usó la de `inventory`, que es
  la referencia de forma—; `engines/identity/` no tiene `package.json` de raíz aunque `inventory` y
  `contability` sí, y T1 no lo pide; el workflow de publicación es `publish.yml`, que es lo que nombra T17.
- **L10** (2026-12-12, decisión del humano sobre la entrega): **una PR por tarea**, T1 a T18, en cadena:
  cada rama nace de la anterior y su PR apunta a la rama padre, que al mergearse retargetea a `main`. La
  rama de T1 es `feat/identity-core` con base `main`. Ninguna tarea se entrega junto con otra, así la
  revisión ve una unidad de comportamiento por vez. El push y el PR de cada tarea quedan autorizados; el
  merge lo decide el humano.
- **L11** (2026-12-12, criterio de "optimizar" en cada tarea): optimizar acá no es micro-ajuste, es no
  gastar de más donde el motor se va a usar de verdad. Se verifica así, por capa:
  - **Autorización**: los permisos efectivos se resuelven **una vez** por request (`Set` de claves: unión de
    roles de la membresía ∩ catálogo habilitado) y `can()`/`require()` consultan ese `Set`. Nunca una query
    por permiso ni una resolución por chequeo.
  - **Aplicación**: `SeatLimitReader` se lee una vez por mutación y **dentro** del lock (D16); los conteos son
    `COUNT` en el adaptador, no filas traídas para contar. Los listados paginan como `inventory`.
  - **Adaptador**: índices que cubren las consultas reales (`membership(company_id, user_id)`,
    `session(token_hash)`, `user(email_normalizado)`), `FOR UPDATE` solo sobre la fila de `company` donde D16
    lo pide, y transacciones cortas: **scrypt no corre adentro de la transacción**, se hashea antes de abrirla.
    Revocación masiva de sesiones en un `UPDATE`, no en N+1. `syncPermissions` por `ON CONFLICT` por lote.
  - **scrypt**: los parámetros de D13 se fijan por costo medido con un script de bench (el repo ya tiene
    `engines/inventory/bench` como precedente) y con `maxmem` explícito. El costo de hashing es una decisión de
    seguridad, no una regresión que haya que "optimizar" a la baja.
  - **Pruebas**: nada de `sleep` para ordenar concurrencia —el repo ya pagó flakes por eso (`c075d57`)—:
    barreras y latches.
  - Sin medición o sin una razón estructural (una query menos, una resolución menos por request), no se
    declara "optimizado".

- **L12** (2026-12-12, T2 ejecutada en la rama `feat/identity-user-company-domain`): dominio de usuario
  y compañía, con `RED` observado primero (5 archivos de prueba en rojo por `does not provide an export
  named`, 26 → 28 pruebas después).
  - Objetos de valor en `domain/shared/value-objects/`: `UserId` y `CompanyId` opacos y recortados;
    `Email` (recorte + minúsculas, 254 caracteres, forma `algo@algo.algo`) y `Slug` (derivado del nombre
    por NFD: `Ñandú & Cía.` → `nandu-cia`, 63 caracteres, minúsculas y guiones simples). Ids y email
    comparan por valor normalizado, así que `Ana@Example.COM` y `ana@example.com` son el mismo usuario,
    que es lo que hace usable el único `user(email_normalizado)` de D35.
  - `User` (`active|suspended|deleted`) y `Company` (`active|suspended|archived`) con la matriz de D30 en
    el `rules.ts` de cada agregado: suspender es reversible, `deleted` y `archived` son terminales, y una
    transición fuera de la matriz tira `UserTransitionError`/`CompanyTransitionError` con los dos extremos
    en el mensaje. Un estado desconocido al rehidratar —lo que puede llegar de la base— tira
    `UnknownUserStatusError`/`UnknownCompanyStatusError` en vez de guardarse.
  - Inmutables: cada transición devuelve una instancia nueva y el original no cambia de estado (probado).
  - Valores fijados acá y no en D13: 120 caracteres de nombre de compañía, 63 de slug, 254 de email.
    Ninguno es una decisión de negocio, son los límites de la forma.
  - API pública: `Company`, `CompanyError`, `CompanyId`, `CompanyIdError`, `DomainError`, `Email`,
    `EmailError`, `Slug`, `SlugError`, `User`, `UserError`, `UserId`, `UserIdError`. Gate verificado:
    `pnpm check` exit 0 (identity-core 28 pruebas), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L13** (2026-12-12, revisión nativa de T2, lineage `review-10653bb5f555298d`): el candidato de T2 se
  revisó con los lentes `risk` y `reliability` (2 reviewers + 1 refuter + 1 validador dirigido, todos
  `pi_host_relay`). Resultado: **aprobado y acknowledgeado**, con dos hallazgos que valen la pena.
  - **CRÍTICO, corregido (`a4fae05`)**: `props.status ?? "active"` convertía un `null` en `active` antes
    de la guarda, así que un usuario o compañía suspendida que volvía de la base con `null` se
    reactivaba en silencio. Ahora solo un estado *ausente* toma el valor por defecto; uno presente e
    inválido, `null` incluido, tira `UnknownUserStatusError`/`UnknownCompanyStatusError`. Las dos pruebas
    fallaron contra el build anterior y pasan contra este.
  - **Advertencia, corregida (`2be0f9e`, después del cierre)**: la forma del email aceptaba
    `ana@example..com` y `ana@.example.com`. Ningún servidor de correo los toma y habrían entrado a la
    clave única de D35 como direcciones inutilizables. La corrección no forma parte del candidato
    aprobado: es trabajo posterior, como pide la política de la revisión.
  - Lección para T3 en adelante: una guarda que valida un valor opcional tiene que distinguir "no vino"
    de "vino mal". Es el mismo patrón que van a necesitar `Invitation`, `Credential` y las settings.

- **L14** (2026-12-12, T3 ejecutada en la rama `feat/identity-user-company-domain`, escrita por un
  worker y verificada por el padre): `Membership` (`active|suspended|removed`, `occupiesSeat` verdadero
  para activa **y** suspendida — S20/D26), `Role` (`isSystem`, claves de permiso opacas,
  `assertCanBeDeleted` que se niega con la cantidad de miembros — S16/D20), `membership.roleIds` con
  asignación y revocación por copia (S19/D27) y `resolveEffectivePermissions(membership, roles)` que
  devuelve un `Set` nuevo en una sola pasada.
  - **Invariantes del owner** como operaciones explícitas de `CompanyMemberships` (S18/D22):
    `leave`, `remove`, `demote` y `transferOwnership`, con el rol `owner` identificado **por id** y
    nunca por nombre (D23). El último owner activo no se va, no se quita y no se degrada; un `admin` no
    toca al owner; la transferencia exige que quien transfiere sea owner activo y que el destino esté
    activo y no sea owner todavía. La colección es inmutable: cada operación devuelve una nueva.
  - Decisiones que el plan no fijaba y quedan acá: la transferencia es un traspaso (el que transfiere
    pierde el rol), sumar otro owner es asignar el rol; los permisos efectivos no filtran por estado de
    la membresía, eso lo decide `can()`/`require()` en T11 (D29).
  - **L13 aplicada** a `status`, `roleIds`, `isSystem`, `permissionKeys` y `ownerRoleId`: cada uno
    distingue "no vino" de "vino mal", con las dos ramas probadas.
  - API pública: `CompanyMemberships`, `Membership`, `MembershipError`, `MembershipId`,
    `MembershipIdError`, `OwnershipError`, `Role`, `RoleError`, `RoleId`, `RoleIdError`,
    `resolveEffectivePermissions`. Gate verificado: `pnpm check` (identity-core **80 pruebas**),
    `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L15** (2026-12-13, revisión nativa de T3, lineage `review-34d52f60b6235706`): `risk` + `reliability`,
  2 reviewers + 1 refuter + 1 validador. **Aprobado y acknowledgeado**, con una corrección obligatoria y
  tres advertencias posteriores que también valían la pena.
  - **CRÍTICO, corregido (`3fe25dd`)**: la forma del email que había estrechado en T2 rechazaba dominios
    internacionalizados (`ana@münchen.de`) y literales de dirección que **sí** aceptaba la revisión base.
    Regresión de entrada no pedida. Ahora solo se rechazan las etiquetas vacías alrededor de un punto; el
    resto queda tan abierto como estaba.
  - **CRÍTICO declarado refutado y corregido igual**: `remove`/`demote` autorizaban al actor con
    `isOwner(actor)` y no con `isActiveOwner(actor)`, así que un owner suspendido conservaba el mando.
    Refutado por el refuter, pero es real: una membresía inactiva no gobierna. Ahora tira
    `InactiveActorCannotChangeOwnerError`.
  - **Advertencias corregidas**: `resolveEffectivePermissions` ya no concede nada a un rol de otra
    compañía con el mismo id (los ids no son globales), y `CompanyMemberships` rechaza dos membresías del
    mismo usuario en la misma compañía (contaría el cupo dos veces).
  - Lección para el resto del motor: **quien autoriza tiene que estar activo**. La misma pregunta va a
    aparecer en `can()`/`require()` (T11) y en las operaciones con `FOR UPDATE` (T12/T14).

- **L16** (2026-12-13, T4 ejecutada en la rama `feat/identity-permission-catalog`, worker + verificación
  del padre): catálogo de permisos que el host registra al construir el motor (S17/D28), sin ninguna
  clave de negocio adentro.
  - `PermissionKey`: al menos dos segmentos separados por punto, `[a-z0-9-]`, hasta 100 caracteres; sin
    recorte ni minúsculas automáticas, porque la clave es un identificador persistido (D35).
  - `PermissionCatalog`: valida en el constructor —claves únicas, `replaces` que apunte a una clave
    **no** registrada, y dos entradas que no reclamen el mismo retiro— y expone `has`, `require`, `keys`,
    `canDisable` y `replacementFor`. `canDisable` es total: una clave desconocida o retirada responde
    `false` en vez de tirar, porque T11 la va a consultar contra filas que pueden estar retiradas.
  - Retiro (D28): una clave que alguna entrada declara en `replaces` queda retirada, no se registra y
    sólo se nombra en `replacementFor` para que T14 migre las asignaciones. La migración y el `sync`
    idempotente son de T14; la lista por compañía (`company_disabled_permission`) y `can()`/`require()`
    son de T11.
  - `disableable` ausente vale `true` (la compañía puede ocultar la función, S17); sólo es `false` cuando
    el host lo declara. El motor no hardcodea `identity.role.manage` ni ninguna otra: D21 nombra ejemplos,
    no claves.
  - **L13 y L15 aplicadas**: cada campo opcional distingue "no vino" de "vino mal" (`null` incluido), y no
    existe un flag `enabled` que alguien pueda dejar en falso: si la definición está, el permiso está.
  - API pública: `PermissionCatalog`, `PermissionCatalogError`, `PermissionKey`, `PermissionKeyError`.
    Gate verificado: `pnpm check` (identity-core **100 pruebas**), `pnpm lint` exit 0,
    `pnpm format:check` exit 0.

- **L17** (2026-12-13, T5 ejecutada en la rama `feat/identity-invitation-domain`, worker + verificación del
  padre): agregado `Invitation` (D19, S5, S15). `pending` es el único estado no terminal; `accepted`,
  `revoked` y `expired` no vuelven atrás (D30). `occupiesSeat` es verdadero **sólo** mientras está
  pendiente: revocar o vencer libera el lugar, y aceptar no consume uno nuevo porque convierte el
  reservado en membresía (D25, la regla que la gente se equivoca).
  - El dominio guarda `tokenHash` y **nunca** el token: generarlo y hashearlo es del puerto de T8, y los
    mensajes de error no repiten el hash. Forma: sin espacios, entre 32 y 512 caracteres (un hash más
    corto no es un hash, es una credencial adivinable guardada por error).
  - El dominio no lee el reloj: toda operación que depende del tiempo recibe `now`. `expiresAt` se guarda
    como epoch en milisegundos y se expone por un getter que devuelve una copia, porque `Object.freeze`
    no congela un `Date`.
  - Borde del tiempo probado en `expiresAt - 1`, `expiresAt` y `expiresAt + 1`. Revocar una invitación
    pendiente pero vencida se rechaza con `InvitationExpiredError`: T12 tiene que vencer y después
    revocar, y así no queda un registro que diga "revocada" cuando en realidad venció.
  - API pública: `Invitation`, `InvitationError`, `InvitationId`, `InvitationIdError`. Gate verificado:
    `pnpm check` (identity-core **116 pruebas**), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L18** (2026-12-13, T6 ejecutada en la rama `feat/identity-settings`, worker + verificación del padre):
  `CompanySettings` y `UserSettings` como objetos de valor **cerrados** (D14), no como blob jsonb.
  - Claves desconocidas rechazadas por lista blanca, al construir y al rehidratar. El `name` de la
    compañía **no** está acá y hay prueba de que se rechaza si alguien lo intenta: es columna propia con
    su regla (D15).
  - `schemaVersion` obligatorio y `>= 1` (D42): un jsonb sin versión no se puede migrar después.
  - Tope de **4096 bytes UTF-8**, contados con un contador de puntos de código propio —no `Buffer`, que
    metería una API de Node en el dominio— porque lo que ocupa el jsonb son bytes y un acento no mide lo
    mismo que una `a`.
  - Formas normalizadas y probadas: hex en minúsculas (`#FFAA00` → `#ffaa00`), locale a idioma minúsculo
    y región mayúscula (`ES-ar` → `es-AR`), `logoUrl` sólo `https://` y sin credenciales en la URL (para
    que no termine un secreto adentro del jsonb).
  - `Company` y `User` **no se tocaron**: cablear los settings a las entidades no es esta tarea y habría
    cambiado sus constructores. Queda un comentario diciéndolo.
  - API pública: `CompanySettings`, `CompanySettingsError`, `UserSettings`, `UserSettingsError`. Gate
    verificado: `pnpm check` (identity-core **143 pruebas**), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L19** (2026-12-13, T7 ejecutada en la rama `feat/identity-credential-session`, worker + parámetros
  medidos y elegidos por el padre): `Credential`, `Session` e `IdentityChallenge`, y los números que D13
  dejó abiertos, fijados **midiendo**. Medición de `scrypt` en la máquina donde se decidió (3 corridas,
  `keyLength` 64):
  | N | r | p | tiempo | memoria |
  | --- | --- | --- | --- | --- |
  | 2^14 | 8 | 1 | 115 ms | 16 MB |
  | 2^15 | 8 | 1 | 232 ms | 32 MB |
  | 2^16 | 8 | 1 | 457 ms | 64 MB |
  | 2^17 | 8 | 1 | 929 ms | 128 MB |
  Elegido **2^15 / r=8 / p=1**: 232 ms por login y 32 MB por hash concurrente. 2^17 da 929 ms y 128 MB
  por login —diez logins simultáneos son 1,28 GB—, y el freno de la fuerza bruta no es el costo del hash
  sino el lockout por credencial (D34) y el límite del borde. Subirlo después es cambiar una constante,
  no migrar: los parámetros viajan adentro del string del hash y se re-hashea en el próximo login (D38).
  - Plazos: sesión **12 h** por ventana, **7 días** de tope absoluto por cadena (rotar corre el
    vencimiento sin pasar el tope); verificación de email **24 h**; reset de contraseña **30 min**;
    invitación **7 días** (número de referencia para T12, el dominio recibe `expiresAt`).
  - `Credential` guarda lo que produjo el hasher y nada más: no hashea ni compara, y `withHash` devuelve
    una instancia nueva con la `algorithm` nueva (S21/D38). `Session` guarda el hash del token, nunca el
    token, y `revoke` no es idempotente: revocar algo ya revocado o vencido es un error con nombre, así
    que T8/T14 tienen que vencer y después revocar. `IdentityChallenge` es de un solo uso y lleva
    `purpose` (D31).
  - Las reglas de instante y de forma del hash quedaron en `shared/rules` en vez de una cuarta copia de
    los límites de la invitación; `Invitation` no se tocó.
  - API pública: `Credential`, `CredentialError`, `IdentityChallenge`, `IdentityChallengeError`,
    `Session`, `SessionError`, `SessionId`, `SessionIdError`, `SCRYPT_PARAMETERS`, `SESSION_TTL_MS`,
    `SESSION_MAX_LIFETIME_MS`, `VERIFY_EMAIL_TTL_MS`, `RESET_PASSWORD_TTL_MS`, `INVITATION_TTL_MS`.
    Gate verificado: `pnpm check` (identity-core **187 pruebas**), `pnpm lint` exit 0,
    `pnpm format:check` exit 0.

- **L20** (2026-12-13, T8 primera mitad en la rama `feat/identity-ports-register`, worker + verificación y
  una corrección del padre): llega la capa de aplicación — `ApplicationError` (D8), los puertos compartidos
  y los casos de uso `Register` y `ValidateSession`, con fakes funcionales en los tests (D9: ni mocks ni
  biblioteca de mocks).
  - Puertos: `Clock` (el core nunca lee el reloj), `IdGenerator` (ids opacos), `PasswordHasher` (hashea,
    verifica **en tiempo constante** y dice si un hash quedó atrás de los parámetros; el string guardado
    lleva su algoritmo y sus parámetros), `TokenGenerator` (emite el token y devuelve el crudo **y** el hash;
    el crudo va al host y no se persiste) y los tres repositorios, con la sesión única expresable sin SQL.
  - **Corrección del padre sobre el worker**: el comentario de `domain/session/dto.ts` decía que el token se
    hashea con `PasswordHasher`. Falso y peligroso: scrypt por request serían 232 ms y 32 MB en **cada**
    validación de sesión, o sea un DoS de regalo. El token se hashea con `TokenGenerator.hash`: ya es opaco
    y de alta entropía, y el hash caro se reserva a la contraseña, que la elige una persona.
  - Hallazgos que quedan anotados para la segunda mitad: falta `findByUserId` en `CredentialRepository`, y
    `ValidateSession` todavía no mira el estado del usuario.
  - API pública: `ApplicationError`, `Register`, `RegistrationError`, `SessionValidationError`,
    `ValidateSession`. Gate verificado: `pnpm check` (identity-core **209 pruebas**), `pnpm lint` exit 0,
    `pnpm format:check` exit 0. Cero `node:*` importado por el paquete.

- **L21** (2026-12-13, T8 segunda mitad en la rama `feat/identity-session-usecases`, worker + dos
  correcciones del padre): `Login`, `Logout`, `Refresh`, `ChangePassword`, `RevokeSession`,
  `RevokeAllSessions` y `ListSessions`, más el cierre de los dos huecos que dejó L20
  (`CredentialRepository.findByUserId` y `ValidateSession` rechazando a un usuario no activo, que hasta
  ahora dejaba a un suspendido con sesión viva).
  - **Sesión única (S7)**: `Login` revoca la sesión activa anterior en la misma llamada y **antes** de
    emitir la nueva; si la emisión falla, el usuario vuelve a entrar, que es mejor que quedar con dos
    vivas. El adaptador envuelve las dos escrituras en una transacción (T14).
  - **D33**: `ChangePassword` revoca **todas** las sesiones. Una contraseña nueva con sesiones viejas
    vivas es exactamente el bug que esa decisión existe para evitar.
  - **IDOR**: `RevokeSession` sólo revoca sesiones del `userId` que la pide; el actor se pasa como
    argumento, nunca se lee de la sesión que se está revocando.
  - **Un solo error para todo desenlace fallido** (correo desconocido, cuenta sin credencial,
    contraseña mal, usuario suspendido): distinguirlos le entrega el padrón de usuarios a quien prueba
    contraseñas.
  - **Corrección 1 del padre (canal temporal)**: el worker había dejado que un correo desconocido
    respondiera **sin** verificar contraseña, y lo había fijado en una prueba. Eso responde en
    microsegundos contra 232 ms de una contraseña mal: el tiempo alcanza para enumerar cuentas. Ahora
    hay un hash de relleno (`TIMING_DECOY_HASH`) y la prueba afirma **una** verificación en ese caso.
  - **Corrección 2**: el comentario de `domain/session/dto.ts` decía `PasswordHasher`; el token se
    hashea con `TokenGenerator.hash` (L20), porque scrypt por request es un DoS de regalo.
  - `Refresh` también rechaza usuarios inactivos y respeta el tope absoluto de la cadena; `ListSessions`
    devuelve sólo las activas, más nuevas primero.
  - API pública: `AuthenticationError`, `ChangePassword`, `InactiveUserError`, `ListSessions`, `Login`,
    `Logout`, `Refresh`, `RevokeAllSessions`, `RevokeSession`, `SessionRevocationError`. Gate verificado:
    `pnpm check` (identity-core **280 pruebas**, 1329 en el monorepo), `pnpm lint` exit 0,
    `pnpm format:check` exit 0.

- **L22** (2026-12-13, T9 ejecutada en la rama `feat/identity-session-usecases`, dominio tocado por el
  padre y aplicación delegada): verificación de correo y recuperación de contraseña sobre
  `IdentityChallenge` (D31), sin que el core mande un correo (D32: devuelve el token y el host decide el
  transporte).
  - **Agregado al dominio (decisión del padre, no del worker)**: `User` gana `emailVerifiedAt` y
    `verifyEmail(now)`. El plan lo dejaba implícito pero D40 dice "crea usuario sin verificar": sin un
    campo, "sin verificar" no es un hecho guardado sino una suposición del host. El instante va como epoch
    y se entrega como copia (`Object.freeze` no congela un `Date`), verificar dos veces es
    `EmailAlreadyVerifiedError` —el segundo intento tiene que morir en el desafío de un solo uso— y un
    usuario borrado no verifica.
  - `VerifyEmail`, `RequestPasswordReset` y `ResetPassword` como casos de uso estáticos sobre los puertos;
    `IdentityChallengeRepository` y `UserRepository.update` agregados a los puertos que ya existían.
  - **Anti-enumeración**: `RequestPasswordReset` responde la misma forma exista o no la cuenta, y sólo una
    de las dos trae token. El host no puede distinguir "no existe" de "te mandamos el correo".
  - **D33**: `ResetPassword` reusa `RevokeAllSessions` en vez de reimplementarlo; un reset con sesiones
    vivas es el bug que esa decisión existe para evitar.
  - Riesgos anotados para T14: `markConsumed` se escribe **después** del efecto (si falla, el link sigue
    sirviendo: hace falta transacción), y el camino de la cuenta inexistente iguala la forma pero no las
    escrituras (queda un resto de canal temporal para el rate limit del borde y el adaptador).
  - API pública: `EmailVerificationError`, `PasswordResetError`, `RequestPasswordReset`, `ResetPassword`,
    `VerifyEmail`, `requireChallengeToken`; en dominio, `User.emailVerifiedAt`, `User.isEmailVerified`,
    `User.verifyEmail`. Gate verificado: `pnpm check` (identity-core **319 pruebas**, 1964 en el monorepo),
    `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L23** (2026-12-13, error de proceso y cómo se cerró): al commitear T9 me equivoqué de rama —quedé en la
  de T8b— y el push llevó T9 a `feat/identity-session-usecases`, así que la PR #21 quedó con T8b + T9
  juntas. El force-push con lease para devolver la rama remota lo **bloqueó el guard de seguridad** aun con
  autorización explícita; reescribir una rama remota no es algo que este entorno permita. Salida sin
  reescritura: rama nueva `feat/identity-session-usecases-t8b` desde el commit correcto (`c7597f8`), T8b
  entregada en la **PR #22**, T9 en la **PR #23**, y la #21 cerrada como superseded con el motivo escrito.
  La rama remota `feat/identity-session-usecases` queda con T9 adentro y sin PR: la puede borrar el humano.
  - Lección: antes de commitear, mirar en qué rama estoy; el guard no me deja arreglar una rama remota, así
    que el costo de equivocarse ahí es una PR cerrada y una rama huérfana, no un `reset`.

- **L24** (2026-12-13, T10 primera mitad en la rama `feat/identity-company-usecases`, worker + verificación
  del padre): `CreateCompany`, `SuspendCompany`, `ArchiveCompany` y `ChangeActiveCompany`, con los puertos
  de compañía y membresía y una unidad de trabajo por compañía que es cómo el core pide el bloqueo de
  D16/D24 sin nombrar SQL. `SeatLimitReader` queda **declarado**; su primer uso real es la segunda mitad.
  - `CreateCompany` crea compañía **y** primer owner en una sola unidad de trabajo (D22): `run()` sin
    bloqueo, porque una compañía que recién nace no tiene fila que bloquear. Slug único: la pre-consulta
    existe para dar un error claro, pero el que decide es el único de la base —hay prueba de dos altas
    simultáneas con el mismo slug, una entra y la otra falla con `SlugAlreadyTakenError`—.
  - `suspend`/`archive` no reimplementan la matriz de D30: cargan bajo bloqueo, delegan en el agregado y
    persisten. El error es el del agregado, no uno nuevo de la capa de aplicación.
  - `ChangeActiveCompany` **no emite una sesión nueva**: valida la sesión con `ValidateSession`, exige
    membresía **activa** en la compañía destino y devuelve la misma sesión con otro `companyId` (mismo id,
    mismo hash de token, mismos vencimientos). Todo desenlace de "compañía no disponible" responde el mismo
    error, byte a byte, para no filtrar si existe.
  - Riesgos anotados: `CreateCompany` no lee `UserRepository` ni la fila del rol (lo atajan las claves
    compuestas de D35 en T14), y `MembershipRepository.insert` devuelve `void` (la carrera por
    `(company_id, user_id)` se reporta en la segunda mitad).
  - API pública: `ActiveCompanyError`, `ArchiveCompany`, `ChangeActiveCompany`, `CompanyManagementError`,
    `CreateCompany`, `SuspendCompany` y el tipo `SeatLimitReader`. Gate verificado: `pnpm check`
    (identity-core **347 pruebas**), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L25** (2026-12-13, T10 segunda mitad en la rama `feat/identity-member-usecases`, worker + verificación
  del padre): `AddMember`, `SuspendMember`, `RemoveMember`, `LeaveCompany` y `TransferOwnership`, todas
  **dentro** de `runLocked(companyId)` y con el cupo leído **después** del bloqueo (D16).
  - Orden de lectura del cupo, que es la decisión y no un detalle: `SeatLimitReader.maxUsers` primero
    —porque el bloqueo ya está tomado y es el número que vale—, después las membresías, después las
    invitaciones pendientes por su propio puerto. Leer el límite antes del bloqueo deja entrar a alguien
    cuando el plan se redujo en el medio.
  - **Cupo efectivo** (D19/D26): activas **+ suspendidas** + invitaciones pendientes. `SuspendMember` no
    lee el cupo en absoluto: suspender no libera lugar, y una lectura que no cambia nada es una lectura
    que confunde.
  - **Invariantes del owner delegados** a `CompanyMemberships`: cada caso de uso carga la colección
    completa bajo el lock, aplica la operación de la colección y persiste lo que cambió. Decidir una
    regla de owner mirando una sola fila es cómo se termina con una compañía sin dueño.
  - `SuspendMember` reconstruye la colección y llama `assertHasActiveOwner`: el último owner activo
    tampoco se puede **suspender**, que era el agujero que quedaba al lado del "no se puede quitar".
  - **Concurrencia sin `sleep`** (L11): fakes con journal y barreras; el caso de los dos owners que se
    quitan mutuamente termina con un owner activo y un rechazo con nombre, y la suite se corrió 15 veces
    sin flake.
  - Anotado para T14: el cupo se cuenta sobre la colección ya cargada, así que el adaptador tiene que
    colapsar el conteo en un `COUNT` en vez de traer filas.
  - API pública: `AddMember`, `LeaveCompany`, `MembershipManagementError`, `RemoveMember`, `SuspendMember`,
    `TransferOwnership`, y el puerto `PendingInvitationReader`. Gate verificado: `pnpm check`
    (identity-core **383 pruebas**, 1461 en el monorepo), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L26** (2026-12-13, T11 primera mitad en la rama `feat/identity-authorization`, worker + auditoría y
  corrección del padre): `GetEffectivePermissions`, `PermissionContext`, `Authorization.can/require` y
  `PlanPermissionSync`.
  - El contexto se resuelve **una vez por request** (D27/L11): unión de roles de la membresía ∩ catálogo
    menos lo desactivado por la compañía. Una membresía no activa resuelve conjunto vacío; un contexto
    vacío es válido y niega todo.
  - `can` responde booleano y `require` tira `PermissionDeniedError` **nombrando sólo la clave**; una clave
    que el catálogo no registra responde `false` en vez de tirar, así una fila vieja no rompe un request.
  - `PlanPermissionSync` calcula el plan de D28 (insert/update/retire/reassign) y nada más: el SQL y la
    transacción son T14.
  - **Auditoría de `if` en el código entregado** (pedido del humano): la política estaba en ramas
    sueltas. En esta misma tarea se corrigió antes de commitear: `PermissionRules.grants(catalog,
    disabled, key)` reemplaza el `if (!catalog.has(...) || disabled.has(...)) continue` del contexto, y
    `SyncRules.decidesInsert/decidesUpdate/decidesRetire` reemplazan la clasificación imperativa del plan.
    El resto de la auditoría (cuatro sitios de dominio) va en la PR siguiente.
  - API pública: `Authorization`, `AuthorizationError`, `GetEffectivePermissions`, `PermissionContext`,
    `PlanPermissionSync`. Gate verificado: `pnpm check` (identity-core **428 pruebas**), `pnpm lint`
    exit 0, `pnpm format:check` exit 0.

- **L27** (2026-12-13, auditoría de política en `if` sueltos, pedida por el humano): se revisó todo lo
  entregado buscando reglas de negocio decididas por ramas sueltas en vez de por predicados con nombre.
  Criterio aplicado: `if (!Rules.isX(...)) throw` **está bien** (la regla decide, la entidad tira); lo que
  está mal es la **cadena de condiciones que decide política** dentro de un agregado o un caso de uso.
  - **Corregido en T11 antes de commitear**: `PermissionRules.grants` (contexto) y `SyncRules.decides*`
    (plan de sincronización).
  - **Corregido en esta PR**: `OwnershipRules` (`isOwner`, `isActiveOwner`, `isLastActiveOwner`,
    `isInactiveOwner`, `canGovernOwners`) reemplaza diez condiciones de D22 repartidas en cuatro métodos de
    `CompanyMemberships`; `RoleRules.deletionVerdict` reemplaza el par `isSystem`/`memberCount` de D20;
    `PermissionRules.resolvesNoPermissions` reemplaza el `||` de "membresía inactiva o sin roles" (D27/L15);
    `SeatRules.hasRoomForAnother` nombra el borde del cupo ("igual al límite no entra nadie").
  - **Queda inline a propósito, con razón**: `assertHasActiveOwner` (`length === 0`, una condición sobre una
    propiedad derivada y un solo error), `!target.isActive` en la transferencia (es un estado de la
    membresía, no una decisión de ownership), y los chequeos de **forma** en constructores (`Number.isInteger`,
    `Array.isArray`) que son guardas de tipo, no política.
  - **Invitation y Session no se tocaron**: sus tres y dos ramas preguntan a `isExpiredAt` y a
    `Rules.canTransition`, que ya son predicados con nombre; lo que había era repetición de una guarda, no
    política anónima.
  - Evidencia: **430/430 pruebas** antes y después (428 + 2 de precedencia de veredictos), sin tocar ninguna
    prueba existente. Gate: `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L28** (2026-12-13, T11 segunda mitad en la rama `feat/identity-role-usecases`, worker + verificación del
  padre): `CreateRole`, `UpdateRolePermissions`, `DeleteRole`, `AssignRole`, `RevokeRole`,
  `DisablePermission` y `EnablePermission`, cada decisión en su módulo de reglas (L27 aplicado de entrada).
  - **Anti-escalada (D23)** en `RoleGrantRules`: se comparan **conjuntos de claves**, nunca nombres ni ids.
    Un rol queda dentro del actor cuando *todas* sus claves están en el conjunto efectivo del actor, y
    reescribir un rol exige alcanzar el de **hoy** y el de **después** —mirar sólo el resultado dejaría que
    un admin vaciara un rol que no alcanza, que es disponer de privilegios ajenos—. Las claves del rol se
    comparan crudas a propósito: una clave desactivada o retirada que el rol todavía nombra cuenta como
    exceso, porque el guard prefiere negar antes que aprobar un conjunto que no pudo verificar.
  - **D17**: una clave que el catálogo no registra se rechaza al crear o editar el rol, y un rol de sistema
    no lo edita el inquilino.
  - **D20/S16**: `DeleteRole` delega el veredicto en el agregado y la negativa **nombra la cantidad**.
  - **D21**: una clave con `disableable: false` no se desactiva; desactivar nunca borra y habilitar restaura
    sin perder asignaciones.
  - **D22**: sacar el rol de ownership por la API de roles se rechaza; la transferencia es su caso de uso
    (`TransferOwnership`, T10).
  - Riesgos anotados para T14: `DeleteRole` cuenta y después borra en dos viajes (un alta concurrente puede
    colarse; hace falta un `DELETE` guardado por `membership_role` o el conteo bajo el lock de compañía), y
    un rol sin claves es asignable por cualquiera (no concede nada, pero conviene saberlo).
  - API pública: `AssignRole`, `CreateRole`, `DeleteRole`, `DisablePermission`, `EnablePermission`,
    `PermissionManagementError`, `RevokeRole`, `RoleManagementError`, `UpdateRolePermissions`. Gate
    verificado: `pnpm check` (identity-core **468 pruebas**, 1546 en el monorepo), `pnpm lint` exit 0,
    `pnpm format:check` exit 0.

- **L29** (2026-12-13, T12 ejecutada en la rama `feat/identity-invitation-usecases`, worker + verificación
  del padre): `InviteMember`, `ResendInvitation`, `RevokeInvitation` y `AcceptInvitation` sobre el lock de
  compañía.
  - **D25, la regla que el plan marcó como la más fácil de romper**: `AcceptInvitation` **no lee el cupo**.
    No es un olvido: aceptar convierte una reserva en membresía y el total no cambia. Si se chequeara, una
    compañía que bajó de plan quedaría con invitaciones ya emitidas y pagadas que nadie puede aceptar. Está
    escrito en el archivo, y verifiqué con grep que `accept-invitation.ts` no usa `SeatLimitReader` ni
    `requireAvailableSeat` en código — sólo en el comentario que explica por qué no está.
  - `InviteMember` sí: lock, `maxUsers` después del lock, conteo de activas + suspendidas + pendientes y
    `SeatRules.hasRoomForAnother`.
  - `ResendInvitation` revoca y emite una nueva **sin leer el cupo en absoluto** (la reserva no se mueve);
    `RevokeInvitation` libera el lugar.
  - **D40 al aceptar**: si el usuario no existe se crea sin verificar con su desafío de email; si la
    membresía no existe se crea activa con los roles invitados. El link de la invitación **no** marca el
    email como verificado. Un email que ya es miembro se rechaza con `MembershipAlreadyExistsError`.
  - **D43 fuera de alcance a propósito**: las claves de idempotencia necesitan un almacén que llega en T14;
    preferí dejar el parámetro afuera antes que inventar medio store.
  - Riesgos anotados: la inserción del usuario, el desafío y la actualización de la invitación son tres
    escrituras y sólo la transacción del adaptador las hace atómicas; y un reenvío deja una fila revocada por
    reenvío, por diseño.
  - API pública: `AcceptInvitation`, `InvitationManagementError`, `InviteMember`, `ResendInvitation`,
    `RevokeInvitation`, `readCompanySeats`, `requireAvailableSeat`. Gate verificado: `pnpm check`
    (identity-core **495 pruebas**, 2140 en el monorepo), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L30** (2026-12-13, T13 ejecutada en la rama `feat/identity-events-audit`, worker + verificación del
  padre): eventos de dominio como **dato devuelto** por el caso de uso (D36: sin bus, sin broker) y el
  puerto `AuditWriter` con `AuditEntry` (D37).
  - Diez variantes y quién las emite: `UserRegistered` (Register), `CompanyCreated` (CreateCompany),
    `MemberInvited` (InviteMember, ResendInvitation), `MemberJoined` (CreateCompany, AddMember,
    AcceptInvitation), `MemberRemoved` (RemoveMember, LeaveCompany), `RoleAssigned` (AssignRole),
    `RolePermissionsChanged` (UpdateRolePermissions), `CompanySuspended` (SuspendCompany), `SessionRevoked`
    (Logout, RevokeSession, RevokeAllSessions, ChangePassword, ResetPassword y el Login que revoca por S7),
    `OwnershipTransferred` (TransferOwnership).
  - **Sin secretos**: cada variante lleva ids opacos y el instante (`occurredAt` en epoch, no un `Date`
    congelable). Verifiqué con grep que las únicas apariciones de `token`, `password`, `hash` y `email` en
    el módulo de eventos son los comentarios que explican por qué no están.
  - **Atomicidad**: una lista de eventos es todo o nada. Un caso de uso que falla devuelve **cero** eventos,
    y hay prueba de eso en los caminos negados (compañía archivada, escalada, cupo lleno, contraseña mal).
  - **Cambio de firma interna, explícito**: ocho casos de uso ganaron un parámetro `clock: Clock` obligatorio,
    porque el instante del evento no puede venir del reloj del sistema (L20). Es API del paquete y merece
    decirse: no hay consumidores todavía (versión `0.0.0`, D10) y el cambio es aditivo en los resultados.
  - `AuditEntry` es una clase congelada y no lleva `payload` libre: la doc del puerto dice las dos reglas que
    el adaptador tiene que cumplir —nunca un secreto, y la entrada la escribe el host, idealmente en la misma
    transacción— y la forma cerrada es lo que impide que se cuele uno.
  - API pública: `AuditEntry`, `IdentityEvents`. Gate verificado: `pnpm check` (identity-core **525 pruebas**,
    2170 en el monorepo), `pnpm lint` exit 0, `pnpm format:check` exit 0.

- **L31** (2026-12-13, T14 primera mitad en la rama `feat/identity-postgres-schema`): nace el paquete
  `@pazos-dev/identity-postgres` con el DDL de D11 y las garantías de D35, y `createSchema`/`dropSchema`
  con la forma del adaptador de `contability`.
  - **D35 en la base, no sólo en el código**: `membership_role` tiene **las dos** claves foráneas
    compuestas —`(company_id, membership_id)` y `(company_id, role_id)`— contra pares `(company_id, id)`
    únicos en `membership` y `role`, así que una membresía de la compañía A con un rol de B la rechaza
    PostgreSQL, no el caso de uso. Hay prueba que lo intenta y verifica el rechazo, con su control positivo
    al lado (el mismo par de la misma compañía entra).
  - **S7 en la base**: índice único parcial `session (user_id) where revoked_at is null`. Una segunda
    sesión viva no se puede insertar; la segunda mitad tiene que revocar la anterior primero, y esa
    obligación quedó anotada.
  - **D41**: ninguna clave de identidad lleva `ON DELETE CASCADE`; hay prueba de que la cadena no existe.
  - Los estados son `text` + `CHECK` en vez de enums (un enum no se altera fuera de transacción y D42 pide
    migraciones compatibles).
  - La verificación de meta-comandos de `psql` es del runner de `inventory`, no del adaptador de
    `contability`: el worker lo corrigió y la implementó acá.
  - Evidencia: **34 pruebas, 34 pasan, 0 saltadas** — 15 estáticas y **19 de integración contra PostgreSQL
    real** (18.6.1), una base descartable por test. `pnpm lint` exit 0, `pnpm format:check` exit 0,
    `pnpm check` del monorepo exit 0.
  - Nota de proceso: este trabajo se hizo en un **worktree propio**
    (`engines-worktrees/identity`), porque otro agente cambió de rama en el checkout compartido mientras
    corría. La rama y los 216 archivos de identity estaban intactos.
  - Queda para la segunda mitad: repositorios, la unidad de trabajo con `SELECT ... FOR UPDATE`, el almacén
    de idempotencia de D43 y `syncPermissions` idempotente.

- **L32** (2026-12-13, T14 segunda mitad en la rama `feat/identity-postgres-schema`, worker + cableado del
  padre): diez repositorios sobre el esquema, `PgDatabase` (un canal de transacción por pool) y
  `PgCompanyUnitOfWork` con `select id from company where id = $1 for update` **antes** del callback.
  - **El lock se prueba, no se declara**: dos `runLocked` concurrentes dejan el segundo esperando, y hay un
    sondeo con `nowait` que demuestra que la fila está bloqueada; con el `for update` quitado, las pruebas
    se ponen rojas.
  - **Atomicidad probada por ausencia**: con el `begin`/`commit` quitado, `Register`, `Login` y
    `AcceptInvitation` dejan filas a medio escribir y sus controles (los mismos caminos sin transacción)
    pasan, así que la prueba mide la transacción y no otra cosa.
  - El repositorio de sesiones **no atrapa** el 23505 del índice parcial: la obligación de revocar antes de
    insertar es del código, no del `catch`.
  - Cableado que tuve que hacer yo: `@pazos-dev/identity-core` como dependencia `workspace:*` del paquete
    postgres (sin ella el adaptador no compila) y el `pnpm install` consecuente.
  - **Defecto real encontrado, todavía abierto**: `session_single_live_uk` ignora las fechas y
    `Session.revoke` se niega a revocar una vencida, así que una sesión que expiró sin ser revocada **ocupa
    el lugar para siempre** y el siguiente login de ese usuario choca con 23505. El worker lo documentó y lo
    fijó con una prueba en vez de taparlo. Se corrige en la tarea siguiente de esta misma rama.
  - Evidencia: **76 pruebas, 76 pasan, 0 saltadas** (PostgreSQL 18.6, una base por test). `pnpm lint` exit 0,
    `pnpm format:check` exit 0, `pnpm check` del monorepo exit 0.
  - Sin escribir y anotado: `credential.failed_attempts`/`locked_until` (D34), los `settings` y
    `security_audit` — ningún puerto los pide en esta mitad; `AuditWriter` sigue siendo el único puerto sin
    adaptador, junto con `SeatLimitReader`, que es del host por D18.

- **L33** (2026-12-13, corrección del defecto de L32, rama `feat/identity-postgres-schema`): una sesión
  vencida sin revocar **ya no deja al usuario trabado para siempre**.
  - El core gana un método de puerto, no de dominio: `SessionRepository.closeExpiredByUser(userId, now)`
    **cierra** las sesiones que ya terminaron por tiempo y no fueron revocadas. Cerrar no es revocar: nada
    decidió que esa sesión terminara, terminó; y por eso `Session.revoke` sigue negándose a revocar una
    vencida, mientras que el índice único parcial sólo mira `revoked_at is null`.
  - `Login` hace **un** barrido, sin condiciones, entre revocar la sesión viva e insertar la nueva.
  - El adaptador lo resuelve en una sola sentencia y anota el instante en que la sesión **de verdad**
    terminó —`least(expires_at, absolute_expires_at)`—, nunca `now()`: escribir `now` diría que murió más
    tarde de lo que murió.
  - El índice único, `Session.revoke` y cualquier `catch` del 23505 quedan **intactos**: la obligación de
    revocar antes de insertar sigue siendo del código.
  - Rojo observado en los dos paquetes: en el core 4 pruebas por el barrido ausente, y en el adaptador el
    defecto mismo, `duplicate key value violates unique constraint "session_single_live_uk"`. Verde:
    **527/527** en identity-core y **79/79** en identity-postgres, PostgreSQL real, 0 saltadas.
  - **Queda abierto, va con decisión**: (1) dos logins simultáneos del mismo usuario pueden hacer que el que
    pierde reciba un 23505 crudo; arreglarlo pide serializar los logins por usuario, y la tarea prohibía
    atrapar el error; (2) `revoked_at` ahora significa dos cosas —"alguien la revocó" y "venció y se cerró"— y
    la fila no las distingue; separarlas pide una columna, o sea un cambio de esquema.

- **L34** (2026-12-13, T14 cierre en la rama `feat/identity-postgres-schema`, worker + tres decisiones del
  humano aplicadas): T14 queda cerrada.
  - **`revoked_at` deja de significar dos cosas**: archivo `135-session-ending.sql` con `closed_at`, un
    `CHECK` que impide que una sesión esté revocada **y** cerrada a la vez, y el índice único parcial movido
    a `where revoked_at is null and closed_at is null`. El barrido escribe `closed_at` y no toca
    `revoked_at`: revocar y cerrar son dos hechos distintos y ahora se pueden auditar por separado.
  - **Logins concurrentes serializados por usuario**: puerto `UserUnitOfWork.runLocked` y
    `PgUserUnitOfWork` con `select id from "user" where id = $1 for update`, tomado al principio de `Login`.
    Prueba: dos logins simultáneos del mismo usuario **los dos resuelven**, queda una sola sesión viva y el
    sobreviviente es el que terminó último; un `nowait` desde otra conexión da `55P03`, y un usuario
    inexistente da `USER_NOT_LOCKABLE` en vez de colgarse.
  - **`SyncPermissions` (D28)**: `PgPermissionRepository` aplica `PlanPermissionSync` en una transacción, con
    `insert ... on conflict do update` para que una carrera no explote. Prueba de primera corrida, de segunda
    corrida **idempotente** (`updated_at` sin cambiar, plan vacío), de clave retirada que conserva sus
    asignaciones y no concede nada, de reactivación, y de renombre que migra las asignaciones — incluso para
    un rol que ya tenía la clave nueva. Una falla forzada deja la tabla vacía: la transacción hace su
    trabajo.
  - **D43 queda como deuda explícita**, por decisión del humano: sin tabla, sin puerto, sin parámetro.
  - Evidencia: identity-core **539 pruebas**, identity-postgres **96 pruebas** (0 saltadas, PostgreSQL real),
    `pnpm lint` exit 0, `pnpm format:check` exit 0, `pnpm check` del monorepo exit 0.
  - Nota de esquema: `135-session-ending.sql` usa `alter table`, así que una base creada **antes** de este
    archivo no se migra sola (`createSchema` se niega si ya existe). Pre-release, sin consumidores.

### Deuda declarada al cerrar T14

- **D43** — claves de idempotencia: necesitan una tabla que D11 no cuenta. Decisión del humano: después.
- **D34** — `credential.failed_attempts` y `locked_until` existen en el esquema y ningún puerto los escribe.
- **`AuditWriter`** — es el único puerto del core sin adaptador; la tabla `security_audit` está creada.
- **`SeatLimitReader`** — es del host por D18, no del adaptador.
- **Settings** — `Company`/`User` no llevan settings y ningún puerto los expone: las columnas quedan `NULL`.
- **`DeleteRole`** — cuenta y después borra en dos viajes; pide `DELETE` guardado o conteo bajo el lock.
- **Un rol sin claves** es asignable por cualquiera (no concede nada, pero conviene saberlo).

- **L35** (2026-12-13, T15 en la rama `feat/identity-postgres-schema`): la prueba de fuego contra PostgreSQL
  real. **12 pruebas de integración nuevas** (108 en el paquete, 0 saltadas):
  - **Cupo bajo concurrencia real** (4): dos `InviteMember` por el último asiento terminan con **una**
    invitación y un rechazo por cupo; lo mismo con `AddMember`; la suspensión **no** libera cupo y la baja sí;
    aceptar **no** consume asiento (D25) aunque la compañía esté por encima del límite.
  - **Dos owners quitándose a la vez** (1): uno gana, el otro es rechazado por el invariante y sobrevive un
    owner activo.
  - **Autorización** (3): permiso desactivado que niega aunque el rol lo tenga y la clave no aparece en el
    contexto efectivo; escalada rechazada por la guarda D23; aislamiento: la membresía de A con el rol de B la
    rechaza la base.
  - **Matriz de sesión** (4): una sola viva, el segundo login revoca la primera, la vencida deja de servir, la
    revocada deja de servir y el reset las revoca todas.
  - El sustituto de la prueba de "borrá la línea y mirá el rojo" son los sondeos `nowait` del arnés: afirman
    que otra transacción **no puede** tomar la fila de `company` mientras el caso de uso lee `maxUsers`. Para
    D25 la prueba no existe por diseño: el invariante es una **ausencia** (no hay chequeo de cupo al aceptar),
    y quitar una línea no puede hacerla fallar — lo que corresponde es que agregarla la rompa.
  - **Incidente y lección**: el primer worker de T15 murió a mitad de camino **dejando la guarda D23
    saboteada** en `role-grant-rules.ts` (con `dist` reconstruido desde el sabotaje). Lo detectó el segundo
    worker, que se negó a tocar `src/` fuera de su superficie; yo restauré el archivo desde el commit, reconstruí
    y la suite volvió a verde. La lección es mía: **no se le pide a un worker que mute código de producción para
    probar un test en un árbol compartido**; el sondeo `nowait` prueba lo mismo sin dejar una mina.

- **L36** (2026-12-13, T16 en la rama `feat/identity-adr-tenancy`): ADR
  `docs/adr/0001-tenencia-plan-y-cobranza.md`, escrito por el padre y no delegado — es prosa de decisiones
  y delegarla es cómo se pierden los matices. Fija las seis decisiones que el plan pedía: la tenencia como
  membresía y no como pertenencia (D3/S2), `puede = permiso AND entitlement` compuesto en el borde (D4), la
  forma del plan en el host y el único dato que cruza al motor —`maxUsers` por `SeatLimitReader` (D18)—, el
  flag de edición como **feature** del plan y no como permiso (S14), la cobranza fuera del repositorio (D5) y
  la consecuencia pendiente (`company_id` en los otros tres motores) declarada como **otra feature con sus
  migraciones**, no colada como consecuencia (D6).
  - Incluye el reparto explícito de quién decide qué al editar una compañía —host: que pueda editarse;
    motor: que este usuario pueda; dominio: qué es un nombre o un tema válidos— y el costo que tiene que el
    motor no conozca el plan: **no puede** decidir qué pasa cuando un plan se reduce, y lo único que
    garantiza es que no se emiten reservas nuevas por encima del límite y que las ya emitidas se aceptan
    (D25).

- **L37** (2026-12-13, T17 en la rama `feat/identity-ci`): el motor entra a la CI y al publish.
  - `.github/workflows/check.yml`: `IDENTITY_TEST_DATABASE_URL` junto a las otras dos, con el mismo
    PostgreSQL de servicio. Los 108 tests de integración del adaptador ahora corren en CI en vez de saltarse
    en silencio (el arnés avisa cuando saltea, así que "verde" no puede significar "no corrió").
  - `.github/workflows/publish.yml`: prefijo `identity-core-v*` en los tags, `identity-core` en las opciones
    de `workflow_dispatch`, y su job con `publish-a-core.yml` igual que los otros dos cores.
  - El paquete sigue en `0.0.0` (D10): el workflow se niega a publicar ese marcador, así que el tag se puede
    crear pero la publicación no ocurre hasta que el humano suba la versión.
  - Verificación: YAML parsea; `actionlint` no está instalado localmente, así que la validación de los
    workflows queda para la corrida de CI sobre esta rama. Honestidad sobre lo que no corrí.

- **L38** (2026-12-13, T18, cierre del motor en la rama `feat/identity-ci`): los tres gates, corridos sobre
  el árbol final y no sobre un intermedio:
  | Gate | Resultado |
  | --- | --- |
  | `pnpm check` | exit 0 — **1725 pruebas** en el monorepo; identity-core **539**, identity-postgres **108** (0 saltadas, PostgreSQL real) |
  | `pnpm lint` | exit 0 |
  | `pnpm format:check` | exit 0 |
  - **Qué quedó construido**: las 21 specs y las 43 decisiones del plan, en tres capas —dominio puro (T2–T7),
    aplicación con puertos (T8–T13) y adaptador de PostgreSQL (T14)— con 539 pruebas de comportamiento contra
    fakes y 108 contra una base real, una por test. **Cero `node:*` en el core**, cero singletons, cero
    estado de módulo.
  - **Las reglas que el motor garantiza hoy**, y dónde: cupo y ownership bajo `FOR UPDATE` de compañía;
    sesión única con índice parcial **y** barrido de las vencidas; revocación total al cambiar contraseña;
    `puede = permiso AND entitlement` con la intersección de D27 resuelta una vez por request; anti-escalada
    por conjuntos de claves y nunca por nombres; aislamiento por `company_id` en claves foráneas compuestas;
    y ningún `ON DELETE CASCADE` sobre identidad.
  - **Lo que queda en manos del humano**: subir las versiones (hoy `0.0.0`, y el workflow se niega a publicar
    ese marcador), crear los tags `identity-core-v*`, configurar el trusted publisher en npm, y decidir si se
    mergean las PRs de la cadena.
  - **Deuda declarada** (está en el bloque de L34 para que no se pierda): D43 claves de idempotencia, D34
    `failed_attempts`/`locked_until` sin puerto, `AuditWriter` sin adaptador, `SeatLimitReader` que es del
    host, los settings sin cablear a `Company`/`User`, el `DeleteRole` que cuenta y borra en dos viajes, y que
    un rol sin claves es asignable por cualquiera.
  - **Lo que este motor no hizo y no promete**: `company_id` en los otros tres motores (ADR 0001, D6), planes y
    cobranza (D5), y cualquier transporte de correo (D32).
