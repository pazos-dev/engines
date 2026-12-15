# Funcionalidades futuras: evaluación sin implementación

Deliverable de T19 (S20 de [`odd/tasks/identity-production-audit.md`](../odd/tasks/identity-production-audit.md)).
Evalúa MFA, passkeys/WebAuthn, OAuth 2.0/OpenID Connect, SSO empresarial, sesiones independientes por
dispositivo, autorización basada en atributos (ABAC), outbox transaccional, caché distribuida,
particionamiento, sharding y extracción del motor como servicio independiente.

Ninguna se implementa en esta feature. Cada una requiere una decisión explícita del humano, su propio
ODD/ADR, migraciones versionadas (D42/A10) y pruebas contra PostgreSQL real. Se mantiene la regla de la
spec: **no Kafka, RabbitMQ, Redis, microservicios ni infraestructura distribuida sin una decisión
explícita y una necesidad justificada** (S20, A15).

Referencias usadas: `D#` son decisiones de [`odd/tasks/identity-engine.md`](../odd/tasks/identity-engine.md);
`S#`/`D#`/`A#`/`T#`/`L#` de la auditoría de producción
([`odd/tasks/identity-production-audit.md`](../odd/tasks/identity-production-audit.md)) se citan con su
documento cuando hace falta distinguirlos. «Specs de diseño» son las S1–S21 de `identity-engine.md`.

## Resumen de recomendaciones

| Funcionalidad | Recomendación |
| --- | --- |
| MFA | Diferir; adoptar con decisión y ADR cuando un host lo exija |
| Passkeys / WebAuthn | Diferir; depende de MFA y de un caso de uso concreto |
| OAuth 2.0 / OpenID Connect | Diferir como relying party; rechazar por ahora como proveedor (choca con D39) |
| SSO empresarial | Diferir; feature propia, posterior a OIDC/SAML y SCIM |
| Sesiones independientes por dispositivo | Ya cubierto en lo esencial por S22; diferir el vínculo criptográfico por dispositivo |
| ABAC | Rechazar por ahora; preferir reglas de dominio y permisos nombrados |
| Outbox transaccional | Diferir hasta que exista un consumidor asíncrono real |
| Caché distribuida | Rechazar por ahora; mantener `RequestScope` por request |
| Particionamiento | Diferir hasta que las mediciones y la retención lo justifiquen |
| Sharding | Rechazar por ahora |
| Extracción como servicio independiente | Rechazar por ahora; el core ya es embebible y el host puede envolverlo |

## 1. Autenticación multifactor (MFA)

**Qué resuelve.** Robo o filtración de contraseña: un segundo factor (TOTP, código por correo/SMS, llave
de seguridad) impide el acceso sólo con la credencial.

**Impacto en contratos y esquema actuales.**

- `credential` (`packages/postgres/src/schema/040-credential.sql`) es una sola credencial por usuario
  (`user_id` PK) y su contraseña es el único factor. MFA exige un modelo de factores por usuario (secreto
  TOTP cifrado, códigos de recuperación, estado de inscripción) — tablas nuevas, no una columna suelta.
- `identity_challenge` (`schema/120-identity-challenge.sql`) sólo admite `purpose in ('verify_email',
  'reset_password')`; un desafío de segundo factor necesita un propósito nuevo (migración) y su
  consumo único bajo lock (D31).
- `Login` hoy emite la sesión al verificar la contraseña. Con MFA, el login pasa a dos pasos: credencial
  válida → desafío pendiente → sesión. Afecta `LoginResult`, `ValidateSession`,
  `ValidateCompanyContext`, `SessionPolicy` (S22/A16), la rotación atómica (D33) y la auditoría (A6/T7).
- El envío del código es transporte del host (D32) y el rate limiting de los intentos del segundo factor
  también es del host (A5); el bloqueo por credencial (D34/A5) no protege por sí solo el paso de MFA.
- `PasswordHasher` permanece igual (D38/S21); un secreto TOTP no es un password y necesita una política de
  cifrado/rotación propia, fuera del puerto actual.

**Prerrequisitos.** Decisión de qué factores se soportan y cuáles son obligatorios por compañía/plan;
flujo de inscripción, recuperación y reinicio de MFA sin perder la protección del último owner (D22, A3);
política de sesiones; auditoría y migración de desafíos; pruebas de concurrencia de códigos de un solo uso.

**Riesgos.** Bypass de MFA por rutas de reset/verificación; enumeración de usuarios; bloqueo de cuentas
legítimas por intentos de segundo factor; custodia del secreto; contratos de `Login` que rompen a todos
los hosts.

**Recomendación: diferir.** Adoptar con decisión explícita y ADR cuando un host lo pida; no colgarlo de la
credencial actual sin diseñar el flujo de dos pasos y su recuperación.

## 2. Passkeys y WebAuthn

**Qué resuelve.** Autenticación resistente al phishing con un autenticador de plataforma (llave de
hardware, biométrico), sin contraseña que reutilizar o filtrar.

**Impacto en contratos y esquema actuales.**

- Requiere almacenar credenciales WebAuthn por usuario: `credentialId`, clave pública, contador de firmas,
  transporte, RP ID/orígenes permitidos, fecha de alta. Es un agregado nuevo, no un formato más en
  `password_hash` (`credential_password_hash_ck` y `credential_algorithm_ck` actuales).
- La verificación de la aserción es criptografía de navegador/servidor con un desafío efímero y de un
  solo uso: encaja con el patrón de `identity_challenge` pero necesita su propio propósito, ceremonia y
  dependencia o implementación de referencia (el core no tiene dependencias de runtime; D38, S8/S21).
- Un puerto nuevo en `application` (verificar attestation/assertion) mantiene el core sin acoplarse a
  `node:crypto` ni a un algoritmo; la implementación de referencia iría en `identity-node`, como
  `ScryptPasswordHasher`.
- Afecta `Login` (dos pasos si convive con contraseña), recuperación, sesiones (D39: los tokens opacos
  bearer siguen siendo el resultado; WebAuthn autentica al usuario, no reemplaza la sesión por un JWT) y
  auditoría (A6).

**Prerrequisitos.** Decidir RP ID y política de orígenes por despliegue; inscripción y recuperación;
convivencia con contraseña/MFA; almacenamiento seguro de claves públicas; pruebas de navegador reales.

**Riesgos.** Configuración de RP ID/orígenes incorrecta, recuperación que degrade la seguridad, contadores
de firma, compatibilidad de clientes, y una superficie criptográfica nueva que el core no debe absorber
sin una implementación de referencia probada.

**Recomendación: diferir.** Es la evolución natural de MFA, no un primer paso; adoptar con decisión y ADR
cuando exista un caso de uso concreto y presupuesto de pruebas.

## 3. OAuth 2.0 y OpenID Connect

Conviene separar dos roles que suelen confundirse:

**a) `identity` como proveedor (autorización/OIDC para apps de terceros).** Resuelve delegar acceso a
clientes externos con consentimiento. Choca de frente con D39: los tokens son opacos con estado en
servidor y **sin JWT ni claims de permisos**; revocar es escribir `revoked_at`. OIDC exige tokens
firmados (JWT), claves de firma, rotación de claves, registro de clientes, consentimiento, PKCE,
`refresh_token`, endpoints estándar y probablemente sesión de usuario en navegador. La auditoría de
producción S3 pide no migrar a JWT sin justificación arquitectónica y decisión explícita. Habría que
reabrir D39 con un ADR; no se hace por inercia.

**b) `identity` como cliente (login con Google/Microsoft/etc.).** Resuelve no manejar contraseñas para
esos usuarios. Necesita una identidad externa vinculada a `user` (proveedor + `sub` único, email
verificado por el proveedor, vinculación anti-apropiación de cuentas —el mismo riesgo que S9 trata para
invitaciones—), y un flujo de registro/login federado. `user` hoy es local (`email_normalized` único) y
`credential` es local; haría falta una tabla de identidades federadas y decidir qué pasa con un usuario
sin contraseña. El intercambio con el proveedor puede vivir en el host, y el core recibiría una identidad
ya verificada por un puerto, sin dependencias de runtime.

**Prerrequisitos.** Decidir el rol (proveedor, cliente o ambos); si es proveedor, ADR que reabra D39 y
diseñe claves, clientes, consentimiento, auditoría y revocación; si es cliente, tabla de identidades
federadas, vinculación segura, política de sesión (S22/A16) y pruebas de anti-apropiación.

**Riesgos.** En el rol proveedor, la complejidad de seguridad (redirect URIs, PKCE, consentimiento,
tokens filtrados) y la contradicción con D39; en el rol cliente, la toma de cuentas por email no
verificado o por vinculación automática, y la dependencia de un proveedor externo.

**Recomendación: diferir en ambos roles; rechazar por ahora el rol proveedor** salvo ADR explícito que
reemplace D39. El host puede integrar un proveedor externo en su borde sin tocar el core.

## 4. SSO empresarial

**Qué resuelve.** Una empresa cliente quiere que sus empleados entren con su IdP corporativo (SAML 2.0
u OIDC), aprovisionar altas/bajas (SCIM) y mapear grupos del IdP a roles de `identity`.

**Impacto en contratos y esquema actuales.**

- Configuración de IdP **por compañía** (protocolo, metadata, certificados, dominios verificados,
  mapeo de grupos a roles), hoy inexistente: `company.settings` es un jsonb visual acotado (D14/D15,
  A8) y no debe mezclar configuración de seguridad con preferencias.
- Dominios verificados por compañía afectan el registro y las invitaciones (`InviteMember`,
  `AcceptInvitation`, S9/D40): quién puede entrar a una compañía deja de depender sólo de una invitación.
- Aprovisionamiento y desaprovisionamiento (SCIM/JIT) deben respetar las invariantes de owner (D22/A3),
  el cupo (D25/D26) y la revocación de sesiones (D33/A4).
- La autenticación recae en un IdP externo: `identity` necesitaría validar aserciones/tokens del IdP,
  vincular identidad externa y decidir si el usuario local puede coexistir con contraseña. La sesión
  sigue siendo de `identity` (token opaco, D39); el IdP autentica, no emite la sesión de negocio.
- Auditoría de accesos federados y de cambios de configuración (A6/T7).

**Prerrequisitos.** Decidir protocolos (SAML y/o OIDC), SCIM, verificación de dominios, política de
convivencia con contraseña/MFA, mapeo de grupos a roles y resolución de conflictos con roles owner y
anti-escalada (A3). Depende de la infraestructura de identidades federadas del punto 3.

**Riesgos.** Aislamiento entre tenants (un dominio o un certificado mal asociado abre otra compañía),
bloqueo del último owner si el IdP deja de aprovisionar, sincronización de bajas lenta o incompleta,
complejidad operativa alta y superficie de ataque de XML/SAML.

**Recomendación: diferir.** Es una feature propia, de alto costo, que sólo se justifica con clientes
empresariales concretos; adoptar con decisión y ADR, después de definir identidades federadas.

## 5. Sesiones independientes por dispositivo

**Qué resuelve.** Que el usuario pueda tener sesiones vivas y distinguibles en móvil y PC, y revocar una
sin tumbar las otras.

**Estado actual.** S22/A16 ya lo cubre en lo esencial: `SessionPolicy` permite
`maxActiveSessionsPerUser >= 1` y `onLimit: "revoke-oldest" | "reject"`; `Login` aplica la política bajo
el lock del usuario; `ListSessions` paginado y `RevokeSession` permiten ver y cerrar sesiones
individuales, y `deviceLabel` (columna `device_label`, check 1..100, migración v4) distingue móvil/PC.
`deviceLabel` es **sólo una etiqueta del cliente**: no vincula hardware, no se verifica y no impide que
un token robado se use desde otro dispositivo.

**Qué faltaría para «independiente por dispositivo» en sentido fuerte.**

- Atar la sesión a una prueba de posesión del dispositivo (clave por dispositivo, DPoP o WebAuthn): es
  un cambio de modelo de tokens, porque hoy son bearer opacos (D39) y una sesión es un token con estado
  en servidor (S7 sustituida por S22). El esquema `session` (`schema/130-session.sql`) necesitaría
  referencia a una credencial de dispositivo y verificación de firma por request.
- Listado/revocación por dispositivo ya existe por id de sesión; no hace falta una tabla de dispositivos
  para el caso «móvil y PC».

**Prerrequisitos.** Decidir si el objetivo es comodidad (ya resuelto) o resistencia al robo de token; en
ese caso, ADR sobre prueba de posesión, tabla de dispositivos, flujos de enrolamiento y recuperación, y
pruebas de concurrencia de rotación.

**Riesgos.** El fingerprinting de dispositivo es privacidad y no es una garantía de seguridad; un token
bearer sigue siendo bearer. La prueba de posesión agrega complejidad a cada request y a la rotación.

**Recomendación: lo funcional ya está (S22); diferir el vínculo criptográfico por dispositivo** hasta que
un modelo de amenaza lo justifique, con decisión explícita. Rechazar el fingerprinting como sustituto.

## 6. Autorización basada en atributos (ABAC)

**Qué resuelve.** Políticas que dependen de atributos del actor, del recurso y del contexto (por ejemplo
«un usuario puede editar sólo los asientos de su sucursal» o «fuera de horario, sólo lectura»).

**Impacto en contratos y decisiones actuales.**

- El modelo actual es RBAC con catálogo de permisos del host (D17, D27, D28) y desactivación por compañía
  (D21): claves granulares que se evalúan con `Authorization.can()`/`require()` (D29) y se resuelven por
  request (T15/S12). No hay motor de políticas ni atributos de recurso en `identity`.
- ABAC requeriría un lenguaje/engine de políticas, fuente de atributos (posiblemente de otros motores),
  puntos de aplicación adicionales y una estrategia de caché/consistencia; choca con «complejidad sólo
  cuando esté justificada» (principio de la auditoría) y con la independencia de motores: las reglas
  sobre un recurso concreto pertenecen al motor dueño de ese recurso, no a `identity`.
- Los ids son opacos y los recursos de negocio no viven en `identity`: un ABAC central necesitaría
  conocer formas de recursos ajenos, acoplando motores.

**Alternativa preferida.** Reglas de dominio pequeñas y nombradas en cada motor dueño del recurso (el
patrón ya usado: guards y rules de dominio) más claves de permiso explícitas cuando haga falta; el host
compone autorización + entitlement. Si en el futuro un caso concreto no se puede expresar así, modelar un
conjunto acotado de atributos en el motor dueño, no un engine genérico central.

**Prerrequisitos.** Casos de uso reales que RBAC no pueda expresar, decisión sobre dónde vive cada
atributo y cómo se audita/prueba.

**Riesgos.** Políticas imposibles de razonar o testear, inconsistencias entre puntos de aplicación,
permisos obsoletos, y acoplamiento entre motores.

**Recomendación: rechazar por ahora.** Preferir permisos nombrados y reglas de dominio; cualquier ABAC
exige decisión y ADR con un caso de uso que lo justifique.

## 7. Outbox transaccional

**Qué resuelve.** Publicar eventos de forma fiable cuando la escritura de negocio y el envío a otro
proceso/servicio deben ser atómicos: se guarda el evento en la misma transacción (outbox) y un
despachador lo entrega con reintentos (entrega al menos una vez).

**Estado actual.** D36: los eventos de dominio se devuelven como dato del caso de uso, sin bus ni broker;
la auditoría de actos aceptados se escribe dentro de la transacción (A6/T7) y la idempotencia es local al
motor (D43/A7). Hoy no hay consumidores asíncronos, ni broker, ni necesidad de entrega entre procesos.

**Impacto si se adoptara.**

- Tabla de outbox por base/motor, con estado, intentos, `available_at` y clave de correlación; el
  despachador debe correr en el host o en un worker, con coordinación entre instancias (bloqueo o
  `SKIP LOCKED`), reintentos, deduplicación por idempotencia del consumidor y limpieza/particionado.
- Si el outbox fuera compartido entre motores, habría que decidir si es un kernel aparte (los motores no
  se importan entre sí; A7 dejó la extracción a kernel compartido como decisión separada).
- Afecta migraciones (D42/A10), mantenimiento (A14) y la garantía de «sin infraestructura distribuida sin
  decisión» (S20/A15). No requiere Kafka/RabbitMQ para un outbox sobre la misma base, pero sí un
  despachador y semántica de entrega.

**Prerrequisitos.** Un consumidor asíncrono real y la necesidad de atomicidad entre negocio y entrega;
decisión sobre alcance (por motor o kernel) y sobre la semántica de fallos.

**Riesgos.** Eventos duplicados o perdidos, backlog, bloqueos de tabla, complejidad de reintentos y
deadlocks; introducirlo «por anticipar escala» viola la regla de la spec.

**Recomendación: diferir.** No construir outbox ni broker hasta que exista un consumidor asíncrono real;
si aparece, adoptar con decisión y ADR, empezando por un outbox local sobre PostgreSQL.

## 8. Caché distribuida

**Qué resuelve.** Compartir entre instancias resoluciones costosas (permisos, sesiones, catálogo) para
bajar latencia y viajes a PostgreSQL.

**Estado actual.** T15/S12 ya optimizó la resolución: proyección agregada de una consulta para permisos
efectivos, `ValidateCompanyContext` con lector agregado y `RequestScope` memoizado por request, sin caché
entre requests ni estado de módulo. La auditoría de producción prohíbe introducir Redis como dependencia
obligatoria y exige que cualquier caché preserve revocación y aislamiento (S12, L22). El guardado de
sesiones ya es por hash indexado (D39) y la revocación es escritura en base.

**Impacto si se adoptara.**

- Una caché entre requests (Redis u otro) exige invalidación o versionado ante revocación de sesión,
  suspensión de usuario/membresía/compañía, cambios de roles/permisos y `SyncPermissions` (T15 documenta
  esos requisitos). Sin eso se aceptan permisos obsoletos silenciosamente, que es exactamente lo que S12
  prohíbe.
- Introduce dependencia operativa nueva, un punto de fallo y un problema de coherencia multi-instancia;
  el borrado de una clave no es atómico con el commit de PostgreSQL.
- No cambia el esquema, pero sí el contrato de invalidación que el host debe cumplir.

**Prerrequisitos.** Medir primero (T17/bench): si la latencia o la carga de PostgreSQL son el cuello de
botella, optimizar consultas/índices o evaluar una proyección materializada (A9 dice que sólo con
benchmarks que lo justifiquen). Si aun así se necesita caché, diseñar versionado por compañía/usuario,
invalidación explícita y política de fallo (fail-closed o ir a base).

**Riesgos.** Sesiones revocadas o permisos retirados que siguen aceptándose, fugas entre inquilinos,
dependencia de infraestructura no justificada.

**Recomendación: rechazar por ahora.** Mantener `RequestScope` por request y la resolución agregada; no
introducir Redis ni caché distribuida sin una decisión explícita basada en mediciones.

## 9. Particionamiento

**Qué resuelve.** Tablas que crecen sin límite (sesiones, desafíos, claves de idempotencia, auditoría)
acumulan costo de índices, vacuum y mantenimiento; particionar por rango de tiempo o por inquilino
permite borrar/archivar por partición y acotar el tamaño de cada una.

**Estado actual.** Los volúmenes medidos en T17 son 1k y 10k usuarios; 100k y 1M están documentados como
escenarios ejecutables **no medidos** (L24). La retención ya se resuelve por barridos por lotes (A14/T14)
y S15 dice evaluar particionamiento únicamente para tablas cuyo volumen lo justifique. A14 deja
explícito «sin particionado hasta que el volumen lo exija».

**Impacto si se adoptara.**

- En PostgreSQL la clave de partición debe formar parte de toda PK/único; las tablas afectadas
  (`session`, `identity_challenge`, `idempotency_key`, `security_audit`) tienen PK/únicos y claves
  foráneas con `company_id`/`user_id` (D35). Las FKs hacia/desde tablas particionadas y el orden de
  locks (A13/T22) necesitan revisión.
- `migrateSchema` (D42/A10) debe crear y versionar particiones y su política de retención; los barridos
  de mantenimiento (A14) cambian de `DELETE` por lotes a `DROP`/`DETACH` de particiones.
- Cambian consultas e índices y las pruebas de migración/actualización con datos existentes.

**Prerrequisitos.** Mediciones reales (no estimaciones, S17) de tamaño, crecimiento, latencia de
mantenimiento y planes de consulta; decisión de tabla, clave y política de retención/archivo.

**Riesgos.** Complejidad operativa y de planes de ejecución, constraints globales imposibles sin la clave
de partición, migraciones largas y bugs de mantenimiento; particionar por anticipado sin datos es
complejidad especulativa.

**Recomendación: diferir.** Mantener los barridos por lotes y revisar particionamiento cuando las
mediciones y la retención lo justifiquen; adoptar con decisión, benchmarks y plan de migración.

## 10. Sharding

**Qué resuelve.** Repartir datos entre varias bases/servidores cuando una sola base ya no alcanza en
capacidad, latencia o ubicación geográfica.

**Por qué no encaja hoy.**

- El modelo es un solo PostgreSQL con pool por configuración y proceso, sin estado en memoria que impida
  escalar horizontalmente (S13/A13). Los benchmarks prueban varias instancias con pools separados sobre
  la misma base (S17/T17), no shards.
- `identity` es multiempresa N:M: un usuario pertenece a varias compañías (D3, S2), y el email
  normalizado es único globalmente (`user_email_normalized_uk`, `030-user.sql`) y el slug de compañía
  también (`company_slug_uk`). Un shard por compañía no puede garantizar unicidad global de email sin un
  directorio global; un shard por usuario complica la pertenencia a compañías y las operaciones bajo lock
  de compañía (D16/D24, cupo).
- Sharding exige enrutamiento, transacciones distribuidas o sagas, coordinación de identificadores y
  consistencia entre shards: infraestructura distribuida que S20/A15 prohíbe sin decisión y necesidad.
- La auditoría de seguridad y la idempotencia tienen FKs a `user`/`company` (D35); repartirlas entre
  shards rompe integridad referencial local.

**Prerrequisitos.** Agotar una sola base (índices, particionamiento, retención, réplicas de lectura si
aplicara) y tener una necesidad de negocio medida; decisión arquitectónica mayor.

**Riesgos.** Complejidad extrema, pérdida de garantías transaccionales, errores de aislamiento entre
shards, costo operativo desproporcionado a la escala actual.

**Recomendación: rechazar por ahora.** Revisar sólo si una sola base, ya optimizada y particionada,
deja de alcanzar, y con una decisión explícita; no es una evolución incremental del esquema actual.

## 11. Extracción de `identity` como servicio independiente

**Qué resuelve.** Que varias aplicaciones o equipos compartan un único servicio de identidad por red,
con despliegue y escalado independientes.

**Estado actual.** `identity` está diseñado como motor embebible: core sin I/O ni framework, puertos
explícitos, `createIdentityEngine({ ports, config })` sin contenedor ni estado de módulo (S19/A12), DTOs
seguros para serializar, errores nombrados y adaptadores separados (`core`, `postgres`, `node`). Ya
existen las piezas que un servicio necesitaría, y el host puede envolverlo en HTTP hoy mismo sin cambiar
el core. La independencia entre motores se mantiene por ids opacos (S16). La spec S20/A15 dice
explícitamente no introducir microservicios sin decisión y necesidad justificada.

**Impacto si se extrajera.**

- Contrato de red nuevo (endpoints, autenticación entre servicios, versionado, timeouts, reintentos), un
  servicio con su propio despliegue/observabilidad, y validación de sesión/permisos por red en cada
  request de cada consumidor.
- La latencia y los fallos del servicio pasan a estar en el camino crítico de todos los motores de
  negocio; la resolución de permisos por request (T15) y la revocación inmediata (A4) deben sobrevivir a
  la red sin cachés obsoletas (S12).
- No cambia el esquema ni las decisiones de dominio; sí el contrato de integración y la operación.

**Prerrequisitos.** Un consumidor real fuera del proceso/repositorio, requisitos de aislamiento o
escalado que el embebido no cubra, y decisión explícita con ADR. El camino natural es un adaptador de
transporte delgado sobre `identity-core` y `identity-postgres`, no reescribir el dominio.

**Riesgos.** Distribuir sin necesidad multiplica modos de fallo, latencia y complejidad operativa;
introducir microservicios «por anticipar escala» está prohibido por S20/A15.

**Recomendación: rechazar por ahora.** Mantener el motor embebible; si algún día hace falta, exponerlo
como servicio desde el host (un adaptador HTTP sobre el core) con decisión explícita, sin romper el core
ni los contratos actuales.

## Regla transversal

Ninguna de estas funcionalidades justifica por sí sola introducir Kafka, RabbitMQ, Redis, microservicios
ni infraestructura distribuida. Cada una, si se decide adoptar, necesita: un caso de uso real, un ADR que
explique el costo y las alternativas, un ODD con specs y tareas, migraciones versionadas (D42/A10),
pruebas contra PostgreSQL real (S18) y respeto de las invariantes ya ganadas (D35, A2–A6, T22).
