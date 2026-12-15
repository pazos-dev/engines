# Auditoría, corrección y optimización del motor identity (production hardening)

Feature de endurecimiento a producción del motor `identity` (auditoría del humano, 2026-12-15).
La arquitectura vigente es válida: no se rediseña ni se agrega complejidad especulativa; seguridad y
consistencia primero, rendimiento después. Estado: diagnóstico y plan presentados; implementación
pendiente de aprobación del humano. Base: `main` en `9e368df` (pila 14→42 mergeada).

## Specs

Las citas son textuales del pedido del humano; la sección de la auditoría va entre paréntesis.

### S1 — Creación de compañías y propietarios (§2)

"Actualmente recibe un \"ownerRoleId\", pero genera internamente el identificador de la compañía y no crea
el rol inicial dentro de la misma operación. Esto puede resultar incompatible con las claves foráneas
compuestas del adaptador PostgreSQL."

"Garantizar:"
- "Creación de la compañía."
- "Creación de sus roles iniciales según la configuración del host."
- "Creación de la membresía del propietario."
- "Asignación del rol owner."
- "Validación del usuario propietario."
- "Ejecución de todas estas operaciones dentro de una única transacción."
- "Rollback completo ante cualquier fallo."
- "Imposibilidad de crear compañías sin un propietario activo."
- "Protección del último propietario."
- "Imposibilidad de degradar, suspender o eliminar propietarios mediante caminos alternativos que evadan
  las reglas."

"No exigir que el consumidor construya previamente un rol perteneciente a una compañía inexistente."

### S2 — Autorización y aislamiento multiempresa (§3)

"Auditar todos los casos de uso que modifican usuarios, compañías, membresías, roles, permisos e
invitaciones." "Revisar especialmente: \"AddMember\". \"InviteMember\". \"AcceptInvitation\". \"AssignRole\".
\"RevokeRole\". \"CreateRole\". \"UpdateRolePermissions\". \"DeleteRole\". \"EnablePermission\".
\"DisablePermission\". \"TransferOwnership\". \"SuspendMember\". \"RemoveMember\"."

"Garantizar:"
- "Ningún actor puede conceder permisos superiores a los propios."
- "La protección anti-escalada se aplica a todos los caminos que conceden privilegios, no únicamente a
  \"AssignRole\"."
- "Los roles de sistema y propietarios reciben las protecciones correspondientes, independientemente del
  conjunto de permisos que posean."
- "Ningún usuario puede actuar utilizando una membresía inactiva."
- "Los permisos efectivos se calculan únicamente dentro de la compañía correspondiente."
- "No se pueden utilizar identificadores de roles, membresías o recursos de otras compañías."
- "Una invitación no permite eludir las restricciones de asignación de roles."
- "Revisar qué ocurre si los permisos de un rol cambian entre la emisión y la aceptación de una invitación."
- "Las comprobaciones de autorización sensibles se realizan dentro de la transacción correspondiente cuando
  sea necesario evitar carreras."
- "Los permisos no se derivan de datos proporcionados por un cliente sin validar."

"Mantener una separación clara entre autenticación, autorización, reglas de dominio y entitlements del plan
contratado." "Definir explícitamente qué garantías corresponden al core y cuáles al host. Las invariantes de
seguridad del dominio no deben depender accidentalmente de que el consumidor recuerde aplicar un guard."
"Evaluar Row-Level Security como defensa adicional, sin introducirlo obligatoriamente si no está
justificado."

### S3 — Sesiones y autenticación (§4)

"Auditar \"Login\", \"ValidateSession\", \"Refresh\", \"ChangeActiveCompany\", \"Logout\", \"ChangePassword\",
\"ResetPassword\" y las operaciones de revocación."

"Garantizar:"
- "Sesiones activas concurrentes configurables (ver S22): sustituye la regla anterior de una única sesión activa por usuario."
- "Validación del estado del usuario."
- "Validación del estado de la membresía."
- "Validación del estado de la compañía."
- "Imposibilidad de operar en compañías suspendidas o archivadas."
- "Revocación efectiva al suspender o eliminar usuarios."
- "Pérdida efectiva del acceso al suspender o eliminar membresías."
- "Invalidación de sesiones al modificar o recuperar contraseñas."
- "Rotación atómica de tokens."
- "Protección frente a escrituras concurrentes que puedan restaurar sesiones revocadas."
- "Consumo único y atómico de desafíos de seguridad."
- "Validación de expiración después de adquirir bloqueos cuando corresponda."
- "Ausencia de condiciones de carrera entre login, refresh, cambio de compañía, suspensión y revocación."
- "Que los cambios de compañía no permitan ejecutar operaciones accidentalmente en otro tenant mediante
  solicitudes concurrentes o pestañas abiertas."

"Mantener los tokens opacos y el almacenamiento de sus hashes. No migrar a JWT sin una justificación
arquitectónica y una decisión explícita." "Revisar si la validación de sesión debe distinguirse de la
validación del contexto autorizado de una compañía."

### S4 — Protección contra fuerza bruta (§5)

"Implementar completamente la decisión D34. Actualmente existen los campos \"failed_attempts\" y
\"locked_until\", pero debe verificarse su integración efectiva con los casos de uso."

"Garantizar:"
- "Registro atómico de intentos fallidos."
- "Política configurable de bloqueo temporal."
- "Retroceso progresivo."
- "Reinicio controlado del contador después de una autenticación exitosa."
- "Seguridad ante intentos simultáneos desde distintas instancias del backend."
- "Protección contra enumeración de usuarios."
- "Respuestas externas que no revelen información sensible innecesaria."
- "Resistencia frente a ataques de denegación de servicio mediante hashing."
- "Estrategia complementaria de rate limiting por IP, cuenta y endpoint en el host."

"Evitar que la política permita bloquear indefinidamente cuentas legítimas mediante intentos maliciosos."

### S5 — Criptografía (§6)

"Auditar las implementaciones reales de \"PasswordHasher\", \"TokenGenerator\" y sus contratos. Si solamente
existen los puertos, proporcionar o documentar una implementación de referencia segura para el host."

"Verificar:"
- "Generación de tokens mediante un generador criptográficamente seguro."
- "Entropía suficiente."
- "Salt aleatorio e independiente por contraseña."
- "Almacenamiento seguro de parámetros y versión del algoritmo."
- "Comparaciones de tiempo constante donde correspondan."
- "Ausencia de secretos en logs, eventos, auditorías y errores."
- "Migración de hashes antiguos mediante rehash."
- "Límites de tamaño de entradas."
- "Límites de concurrencia de operaciones criptográficas."
- "Uso asíncrono de scrypt sin bloquear el event loop."
- "Parámetros de scrypt acordes con recomendaciones vigentes y mediciones reales."
- "Compatibilidad futura con Argon2id sin acoplar el dominio a un algoritmo concreto."

"No reducir la seguridad criptográfica únicamente para mejorar benchmarks."

### S6 — Auditoría de seguridad (§7)

"Completar la implementación del puerto \"AuditWriter\" y la persistencia en \"security_audit\"."

"Registrar, según corresponda:"
- "Logins exitosos y fallidos."
- "Bloqueos de credenciales."
- "Cambios y recuperaciones de contraseña."
- "Revocaciones de sesiones."
- "Cambios de compañía."
- "Creación y eliminación de membresías."
- "Modificaciones de roles y permisos."
- "Transferencias de propiedad."
- "Emisión, aceptación y revocación de invitaciones."
- "Suspensiones de usuarios y compañías."
- "Operaciones administrativas sensibles."
- "Intentos de autorización denegados."

"Cada registro debe disponer, cuando corresponda, de actor, compañía, operación, recurso, instante,
resultado e identificador de correlación." "No guardar contraseñas, tokens originales ni información
sensible innecesaria." "Distinguir claramente eventos de dominio, auditoría de seguridad y logs técnicos."
"Definir qué auditorías deben compartir la transacción de negocio y cuáles deben persistir aunque la
operación sea rechazada." "Diseñar políticas de retención, integridad, acceso restringido y paginación."

### S7 — Idempotencia (§8)

"Completar la decisión D43. Diseñar e implementar un mecanismo reutilizable de idempotencia para operaciones
sensibles, incluyendo cuando corresponda:"
- "Registro de usuarios."
- "Creación de compañías."
- "Creación de membresías."
- "Invitaciones."
- "Transferencias de propiedad."
- "Operaciones administrativas."

"Garantizar:"
- "Persistencia durable."
- "Alcance por operación, actor y compañía según corresponda."
- "Detección de reutilización de una clave con datos diferentes."
- "Comportamiento correcto ante peticiones simultáneas."
- "Atomicidad entre la operación y su registro de idempotencia."
- "Recuperación ante fallos y reintentos."
- "Expiración y limpieza de registros."
- "Ausencia de exposición o almacenamiento inseguro de tokens y secretos en respuestas idempotentes."

"Evaluar si conviene construir este mecanismo como componente reutilizable por todos los motores, evitando
acoplarlos entre sí." "No confundir idempotencia con control de concurrencia: son garantías diferentes."

### S8 — Configuraciones y ciclo de vida (§9)

"Completar las funcionalidades pendientes de \"CompanySettings\" y \"UserSettings\". Implementar los casos
de uso y puertos necesarios para:"
- "Actualizar el nombre de la compañía."
- "Actualizar preferencias visuales."
- "Actualizar tema, colores, idioma y demás configuraciones admitidas."
- "Actualizar las preferencias del usuario."
- "Validar el tamaño y la estructura de los JSON."
- "Versionar y migrar los esquemas de configuración."
- "Evitar pérdida de actualizaciones concurrentes."
- "Validar los permisos necesarios."
- "Respetar los entitlements del plan cuando corresponda."

"Completar o verificar los ciclos de vida de usuarios, compañías y membresías, incluyendo reactivación, baja,
anonimización y conservación del historial." "Definir explícitamente si una membresía eliminada puede volver
a incorporarse y cómo se preserva su historial." "No mezclar datos de negocio con preferencias visuales dentro
del JSON."

### S9 — Invitaciones (§10)

"Auditar completamente el ciclo de vida de las invitaciones."

"Garantizar:"
- "Emisión, reenvío, aceptación y revocación seguras."
- "Expiración correcta."
- "Consumo único."
- "Invalidación de tokens anteriores al reenviar."
- "Revalidación del token y del estado dentro del bloqueo correspondiente."
- "Protección ante aceptaciones y revocaciones simultáneas."
- "Registro persistente de \"accepted_at\", \"revoked_at\" e \"invited_by_user_id\"."
- "Tratamiento correcto de invitaciones duplicadas."
- "Tratamiento correcto de usuarios existentes y nuevos."
- "Validación de roles en la emisión y aceptación."
- "Consistencia del cupo contratado."
- "Posibilidad de completar el onboarding de usuarios invitados."
- "Imposibilidad de apropiarse de cuentas existentes."

"Mantener la decisión de que aceptar una invitación válida convierte una plaza reservada en una membresía,
sin consumir una plaza adicional."

### S10 — Escalabilidad del cálculo de cupos (§11)

"Eliminar las lecturas innecesarias de todas las membresías de una compañía para calcular su cupo.
Actualmente \"readCompanySeats\" utiliza \"listByCompany\", carga las membresías y sus roles y cuenta en
memoria." "Introducir puertos de lectura especializados compatibles con CQRS. El cálculo debe utilizar
consultas equivalentes a: SELECT COUNT(*) FROM membership WHERE company_id = $1 AND status IN ('active',
'suspended');" "Contar también las invitaciones pendientes y no vencidas."

"Garantizar:"
- "No hidratar entidades completas únicamente para contar registros."
- "Consultas específicas para comprobar la existencia de membresías."
- "Índices adecuados."
- "Mantenimiento del bloqueo por compañía."
- "Lectura del límite y del cupo dentro del bloqueo correspondiente."
- "Coordinación entre cambios de plan y operaciones que consumen plazas."
- "Ausencia de sobreasignación bajo concurrencia."
- "Minimización del tiempo durante el que se mantiene el bloqueo."

"Evaluar contadores materializados únicamente si los benchmarks justifican su necesidad."

### S11 — Optimización de PostgreSQL (§12)

"Auditar todas las consultas del adaptador." "Buscar:" "Problemas N+1. Consultas redundantes. Lecturas de
columnas innecesarias. Hidratación excesiva de entidades. Consultas sin paginación. Reescrituras completas de
relaciones que podrían actualizarse incrementalmente. Índices duplicados o innecesarios. Índices faltantes.
Bloqueos excesivamente largos. Transacciones innecesarias. Posibles deadlocks. Problemas de aislamiento entre
transacciones."

"Revisar específicamente: \"PgMembershipRepository\". \"PgRoleRepository\". \"PgSessionRepository\".
\"PgInvitationRepository\". \"PgDatabase\". \"PgCompanyUnitOfWork\". \"PgUserUnitOfWork\". Sincronización del
catálogo de permisos."

"Utilizar \"EXPLAIN (ANALYZE, BUFFERS)\" sobre datos representativos cuando corresponda." "Mantener consultas
parametrizadas." "No eliminar restricciones, claves foráneas ni garantías transaccionales para obtener
mejores cifras de rendimiento."

### S12 — Permisos efectivos y caché (§13)

"Analizar el coste de \"GetEffectivePermissions\" y \"ValidateSession\". Mantener como mínimo la resolución de
permisos una sola vez por petición." "Evaluar:"
- "Reducción de viajes a PostgreSQL."
- "Proyecciones especializadas de lectura."
- "Consultas agregadas cuando sean más eficientes."
- "Caché limitada a la petición."
- "Caché opcional entre peticiones."
- "Versionado e invalidación de permisos."
- "Revocación de sesiones y permisos entre múltiples instancias."
- "Sincronización del catálogo durante despliegues con versiones diferentes de la aplicación."

"No introducir Redis como dependencia obligatoria." "Cualquier caché debe preservar las garantías de
revocación y aislamiento. No aceptar permisos obsoletos silenciosamente para mejorar rendimiento."

### S13 — Conexiones y transacciones (§14)

"Auditar \"PgDatabase\" y el uso de \"AsyncLocalStorage\"."

"Garantizar:"
- "Reutilización de un pool por configuración y proceso."
- "Ausencia de conexiones creadas por cada caso de uso."
- "Liberación correcta de conexiones."
- "Propagación correcta del contexto transaccional."
- "Comportamiento explícito de transacciones anidadas."
- "Rollback ante fallos."
- "Ausencia de escrituras accidentales en autocommit."
- "Gestión adecuada de timeouts."
- "Estrategia para reintentar errores transitorios cuando sea seguro."
- "Orden consistente de adquisición de bloqueos."
- "Ausencia de dependencias de estado en memoria que impidan el escalado horizontal."

"Mantener la gestión del pool en el composition root del host. No introducir singletons globales en el
dominio."

### S14 — Migraciones y compatibilidad (§15)

"Implementar o definir una estrategia completa de migraciones versionadas. Los archivos actuales de creación
de esquema no sustituyen un sistema de migraciones."

"Garantizar:"
- "Versionado del esquema."
- "Registro de migraciones aplicadas."
- "Actualizaciones desde versiones anteriores."
- "Conservación de datos."
- "Migraciones transaccionales cuando sea posible."
- "Protección frente a ejecuciones simultáneas."
- "Compatibilidad con despliegues progresivos."
- "Estrategias de recuperación ante fallos."
- "Migraciones de configuraciones JSON."
- "Evolución segura de permisos retirados y renombrados."
- "Pruebas de actualización sobre bases de datos con información existente."

"No ejecutar migraciones destructivas automáticamente al importar o inicializar el paquete."

### S15 — Retención y mantenimiento (§16)

"Diseñar mecanismos de mantenimiento para: Sesiones vencidas. Sesiones revocadas. Invitaciones vencidas.
Desafíos consumidos. Registros de idempotencia expirados. Auditorías antiguas. Datos de usuarios eliminados o
anonimizados." "Las políticas deben ser configurables y respetar los requisitos de seguridad, auditoría e
integridad referencial." "Evaluar particionamiento únicamente para tablas cuyo volumen lo justifique."

### S16 — Integración con aplicaciones SaaS y otros motores (§17)

"Revisar el contrato de integración de Identity con Inventory, Contability, Catalog y futuros motores.
Mantener la independencia entre motores." "El host debe resolver: Identidad. Compañía activa. Membresía.
Autorización. Plan contratado. Entitlements. Límites de uso. Contexto de ejecución del motor correspondiente."
"Mantener la composición: \"Acceso permitido = autorización válida AND entitlement válido\"" "Auditar qué falta
en los otros motores para garantizar el aislamiento multiempresa, incluyendo \"company_id\", restricciones e
integración del contexto de tenant." "Documentar estas dependencias como features independientes. No
modificar los demás motores indiscriminadamente dentro de esta feature." "Los pagos, facturación de
suscripciones y proveedores externos deben permanecer fuera del motor Identity."

### S17 — Benchmarks y pruebas de escalabilidad (§18)

"Crear un entorno reproducible de benchmarks para Identity, siguiendo el enfoque utilizado en los demás
motores. Medir por separado: Registro. Login. Validación de sesión. Refresh. Resolución de permisos. Creación
de compañías. Creación de membresías. Asignación de roles. Emisión y aceptación de invitaciones. Cálculo de
cupos. Revocación de sesiones."

"Probar escenarios con: 1.000 usuarios. 10.000 usuarios. 100.000 usuarios. 1.000.000 de usuarios. Diferentes
cantidades de compañías. Una compañía con muchas membresías. Muchas compañías con pocas membresías. Distintos
niveles de concurrencia. Varias instancias del backend."

"Registrar: Operaciones por segundo. Latencia p50, p95 y p99. Consumo de CPU. Consumo de memoria. Número de
consultas por operación. Conexiones utilizadas. Espera por bloqueos. Tasa de errores. Crecimiento del
almacenamiento. Coste de las operaciones criptográficas."

"Distinguir benchmarks del core, del adaptador PostgreSQL y de una integración completa." "No presentar
estimaciones como resultados medidos." "No utilizar configuraciones inseguras de PostgreSQL como evidencia de
rendimiento en producción. Si se realizan pruebas sin durabilidad, etiquetarlas explícitamente."

### S18 — Testing y verificación de seguridad (§19)

"Aplicar TDD a cada corrección." "Incluir: Pruebas unitarias del dominio. Pruebas de contratos. Pruebas de
integración con PostgreSQL real. Pruebas de concurrencia. Pruebas de aislamiento multiempresa. Pruebas de
escalada de privilegios. Pruebas de rollback. Pruebas de idempotencia. Pruebas de revocación. Pruebas de
migraciones. Pruebas de regresión. Pruebas con múltiples instancias. Pruebas de errores y recuperación.
Pruebas generativas de invariantes cuando aporten valor."

"Probar especialmente que las garantías sigan funcionando bajo concurrencia, no únicamente mediante
ejecuciones secuenciales." "No utilizar mocks para aparentar que PostgreSQL garantiza una propiedad que no se
ha probado contra una base real."

### S19 — Ergonomía de integración y API pública (§20)

"Auditar la facilidad de utilizar el motor desde una aplicación externa." "Evaluar una composición o factory
que permita construir una instancia reutilizable del motor sin pasar manualmente todos los repositorios y
puertos en cada llamada desde el host." "Conservar la inyección explícita de dependencias y la independencia
de los casos de uso." "No introducir contenedores de dependencias, service locators ni frameworks dentro del
core."

"Revisar: API pública. Contratos de entrada y salida. Errores tipados. DTOs seguros para serialización.
Exposición accidental de hashes o campos internos. Documentación. Ejemplos reales de integración.
Compatibilidad de versiones. Separación entre core y adaptadores. Facilidad para implementar adaptadores
alternativos."

### S20 — Funcionalidades futuras (§21)

"Evaluar y documentar, sin implementarlas automáticamente: Autenticación multifactor. Passkeys y WebAuthn.
OAuth 2.0 y OpenID Connect. SSO empresarial. Sesiones independientes por dispositivo. Políticas de
autorización basadas en atributos. Outbox transaccional. Caché distribuida. Particionamiento. Sharding.
Extracción del motor como servicio independiente."

"Estas funcionalidades requieren decisiones explícitas y necesidades justificadas. No introducir Kafka,
RabbitMQ, Redis, microservicios ni infraestructura distribuida únicamente por anticipar una escala que todavía
no existe."

### S21 — Instrucciones de trabajo, metodología y cierre (§1, §22, §23)

"Antes de implementar:" "Revisar todas las PR de Identity, sus dependencias, ramas base y estado actual."
"Leer los \"AGENTS.md\", las skills, el estándar de ingeniería y las decisiones arquitectónicas existentes."
"Revisar \"identity-engine.md\" e \"identity-stack-fixes.md\"." "Utilizar Engram para recuperar y persistir
las decisiones del proyecto." "Utilizar CodeGraph para identificar dependencias, llamadas, contratos y código
reutilizable." "Contrastar todos los hallazgos de este documento con el código actual. No implementar
correcciones de problemas que ya estén resueltos." "Crear un documento ODD con especificaciones, decisiones,
tareas, prioridades, dependencias y criterios de aceptación." "Presentar el diagnóstico y el plan antes de
comenzar a modificar código." "Utilizar el orquestador para delegar tareas independientes a agentes
especializados, evitando modificaciones concurrentes incompatibles."

"Respetar Clean Architecture, SOLID, CQRS, TDD, inversión de dependencias y el estándar Pragmatic
Engineering." "Las políticas de negocio deben estar encapsuladas en Rules y Guards cuando corresponda. No
eliminar condicionales sencillos mediante abstracciones innecesarias."

"Cada tarea debe seguir el siguiente ciclo: 1. Recuperar contexto y decisiones mediante Engram. 2. Inspeccionar
el código y sus dependencias mediante CodeGraph. 3. Identificar las especificaciones y decisiones aplicables.
4. Definir el alcance y los criterios de aceptación. 5. Escribir pruebas que reproduzcan el problema.
6. Verificar RED. 7. Implementar la solución mínima completa. 8. Verificar GREEN. 9. Revisar arquitectura,
seguridad, rendimiento y resiliencia. 10. Ejecutar las verificaciones correspondientes. 11. Registrar
decisiones, resultados y limitaciones. 12. Crear un commit verificable y una PR con alcance coherente."

"El orquestador debe coordinar agentes independientes cuando sea conveniente y controlar sus resultados. Las
revisiones críticas de seguridad no deben depender exclusivamente del agente que implementó el cambio."

"Criterios de cierre": "Las invariantes críticas estén garantizadas. Los hallazgos de seguridad estén resueltos
o explícitamente aceptados con medidas compensatorias. La persistencia y la auditoría estén completas para el
alcance aprobado. Las operaciones sensibles sean transaccionales. El aislamiento multiempresa esté verificado.
Existan migraciones seguras. Los benchmarks sean reproducibles. La API pública esté documentada. Las pruebas
de PostgreSQL real se ejecuten efectivamente en CI. \"pnpm check\", \"pnpm lint\" y \"pnpm format:check\"
finalicen correctamente. Se complete una revisión independiente del candidato final."

### S22 — Sesiones activas concurrentes configurables (pedido del humano, 2026-12-15)

"si y con respecto a las sesiones activas poder colocar la opcion de uqe tenga dos en ves de comprar a 1
poder configurar 2 o 3 sesiones por ejempmo por si se quiere ver en el movil y la pc o por dispositivo"

Sustituye el requisito anterior de "Una única sesión activa por usuario": la política de máximo de sesiones
vivas por usuario es configurable por el host (por ejemplo 1, 2 o 3) para permitir móvil y PC u otros
dispositivos. El resto de las garantías de sesión (estado de usuario/membresía/compañía, rotación atómica,
revocación total, tokens opacos) sigue vigente para cada sesión viva.

## Decisions

Propuestas por el agente (pendientes de aprobación del humano junto con el plan; ninguna toca código aún).

- **A1 — CreateCompany atómica con roles iniciales.** Nueva API: `input = { name, slug?, ownerUserId, roles:
  RoleSeed[] (plantilla del host: base + owner) }`; genera `companyId`, `roleIds` y `membershipId` con
  `IdGenerator`; en un único `unitOfWork.run` valida usuario propietario activo, inserta compañía, roles
  iniciales (owner `isSystem: true`), membresía activa del owner y `membership_role`; consulta `SeatLimitReader`
  dentro de la transacción si el host lo aporta (compañía nueva ⇒ `maxUsers >= 1`); devuelve CompanyCreated +
  MemberJoined + RoleCreated; ningún fallo deja compañía sin owner. Cambia el contrato público del slice 24.
- **A2 — Contexto de actor en el core (fail closed).** Los casos de uso que conceden o modifican privilegios
  reciben el contexto del actor (`actorUserId` + `companyId` + `membershipId`) y aplican `RoleGrantRules` y
  reglas de ownership dentro de la transacción/bloqueo; contexto ausente o inactivo ⇒ error nombrado. El host
  conserva su guard HTTP (`Authorization.require`), pero la invariante ya no depende de que se acuerde.
- **A3 — Protección de owner y roles de sistema independiente de permisos.** Solo un owner activo asigna o
  revoca el rol owner y toca (suspende/quita/degrada) a un owner; "último owner activo" queda en el dominio;
  `isSystem` bloquea modificación, borrado y asignación fuera de plantilla; `AddMember`, `InviteMember`,
  `AcceptInvitation`, `SuspendMember`, `RemoveMember` y `TransferOwnership` comparten la misma regla.
- **A4 — Validación de sesión vs contexto de compañía.** `ValidateSession` queda como liveness de sesión +
  usuario activo. Nuevo caso de uso `ValidateCompanyContext` (sesión + usuario activo + membresía activa +
  compañía activa + permisos efectivos) que usa el host en cada request; `Login` rechaza compañías
  suspendidas/archivadas; `SuspendMember`/`RemoveMember` revocan las sesiones de esa compañía y
  `SuspendCompany`/`ArchiveCompany` las de toda la compañía; `ChangeActiveCompany` revalida dentro del lock.
- **A5 — D34 acotado y configurable.** Política del host `{ maxFailedAttempts, baseDelayMs, maxDelayMs,
  lockCapMs? }`: `locked_until = now + min(baseDelayMs * 2^(attempts-maxFailedAttempts), maxDelayMs)`;
  chequeo de bloqueo antes del KDF; contador atómico dentro del lock de usuario; éxito lo reinicia; intentos
  durante el bloqueo no lo extienden; error externo opaco idéntico a credenciales inválidas. Rate limiting
  por IP/cuenta/endpoint documentado como del host.
- **A6 — Auditoría: aceptadas en la transacción; rechazos durables.** `AuditWriter.record` dentro del UoW de
  negocio para operaciones aceptadas; rechazos (login fallido, denegación de autorización) en unidad fuera de
  la transacción del intento, con id de correlación y sin secretos. Se agrega `PgAuditWriter`.
- **A7 — Idempotencia local al motor, no kernel.** Tabla `idempotency_key` en identity con clave lógica
  `(operation, companyId, actorId, key_hash)`, `request_hash` para detectar reuso con datos distintos (error
  nombrado), `expires_at`, resultado no sensible (ids; nunca tokens); inserción atómica dentro de la misma
  transacción que la operación; reintento concurrente resuelve replay/conflicto; limpieza por expiración.
  Extraer a kernel compartido queda como decisión aparte (los motores no se importan entre sí).
- **A8 — Settings y rename con puertos y concurrencia.** `RenameCompany`, `UpdateCompanySettings`,
  `UpdateUserSettings` con VO cerrados, 4 KB/schemaVersion/migración, permiso
  `identity.company.settings.write`, patch parcial sobre fila bloqueada, persistencia jsonb; `name` sigue
  siendo columna (D15).
- **A9 — Cupos por COUNT especializado.** Puerto de lectura `SeatUsageQueries.countOccupied(companyId)` (SQL
  `count(*)` con `status in ('active','suspended')`) + `countPendingByCompany(companyId, now)` ya existente;
  `readCompanySeats` sin hidratar membresías; la colección completa solo donde las reglas de owner la exigen;
  sin contadores materializados hasta que el benchmark lo justifique.
- **A10 — Migraciones versionadas + D42.** `migrateSchema` con tabla `schema_migration`, advisory lock,
  migraciones hacia adelante transaccionales e idempotentes, compatibilidad una versión atrás, migración de
  JSON y de permisos retirados/renombrados; `createSchema/dropSchema/readSchema` siguen para tests/fresh;
  nada destructivo automático al importar el paquete.
- **A11 — Cripto de referencia en paquete aparte.** Nuevo paquete `@pazos-dev/identity-node` (nombre a
  confirmar en la tarea) con `ScryptPasswordHasher` y `CryptoTokenGenerator` usando solo `node:crypto`:
  scrypt async con N=2^15, r=8, p=1, salt 16 B por contraseña, formato `scrypt$N$r$p$salt$hash`, `verify`
  tiempo constante, `needsRehash` por versión/parámetros, `decoyHash` del mismo costo, límites de tamaño de
  entrada y de concurrencia; tokens CSPRNG ≥128 bits, digest sha-256 y comparación tiempo constante. El core
  sigue sin dependencias.
- **A12 — API pública: factory y DTOs redactados.** `createIdentityEngine({ ports, config })` real en core
  (bundle de casos de uso, sin DI container), DTOs de vista sin `tokenHash`/`passwordHash` en resultados
  (`list-sessions` y similares), paginación revisada, README raíz y de paquetes actualizados. Cambio de
  contrato público: queda registrado en la spec y en el informe final.
- **A13 — PostgreSQL: updates incrementales y transacciones explícitas.** Diff incremental de
  `membership_role` y `role_permission` en lugar de borrado+reinserción total; batch de
  `persistChangedMemberships`; política explícita de transacción anidada (join documentado);
  `statement_timeout`; retry solo de errores transitorios en operaciones idempotentes; orden de locks
  documentado (compañía → usuario → sesión/credencial); índices faltantes; `EXPLAIN (ANALYZE, BUFFERS)`
  antes/después.
- **A14 — Retención host-driven.** Casos de uso/barridos por lotes y configurables para sesiones vencidas o
  revocadas, invitaciones vencidas, challenges consumidos, claves de idempotencia expiradas y auditoría por
  antigüedad; sin particionado hasta que el volumen lo exija.
- **A15 — Fuera de esta feature (solo documento).** Funcionalidades futuras (§21), contrato de integración con
  otros motores (§17) y lo que les falta (`company_id`, restricciones, contexto de tenant) como features
  independientes; nada de Kafka/RabbitMQ/Redis/microservicios.
- **A16 — Política de sesiones concurrentes configurable (S22).** `SessionPolicy { maxActiveSessionsPerUser
  (default 1), onLimit: "revoke-oldest" | "reject" }` en la configuración del host; `Login` bajo el lock de
  usuario cuenta las sesiones vivas (puerto de conteo especializado) y aplica la política: si hay lugar
  inserta la nueva; si está lleno, según `onLimit` revoca la más antigua (por `last_used_at`/`created_at`) o
  rechaza con `SessionLimitReachedError` nombrado. El índice único parcial `session_single_live_uk` se
  reemplaza por un índice no único (`where revoked_at is null and closed_at is null`) vía migración (T8); la
  serialización por usuario (`FOR UPDATE`) garantiza que el tope no se supere bajo concurrencia. "por
  dispositivo": las sesiones siguen siendo tokens independientes; el alta y `ListSessions` pueden aceptar una
  etiqueta opaca de cliente/dispositivo para distinguirlas, sin vincular la sesión a hardware. `Refresh`,
  guards de `revoke/rotate/moveCompany` y `revoke-all` no cambian de semántica.

## Tasks

Leyenda: P0 crítico · P1 alto · P2 medio/documental. La ruta (inline/worker) se decide al ejecutar cada tarea,
respetando superficies de edición disjuntas. Los hashes de commit se completan al cerrar cada tarea.

| ID  | S# | Prio | Depende de | Ruta | Criterio de aceptación | Commit |
| --- | --- | --- | --- | --- | --- | --- |
| T1  | S1 | P0 | — | por asignar | CreateCompany crea compañía + roles iniciales (plantilla host) + rol owner + membership owner + membership_role en una tx; valida usuario activo; rollback total; test PostgreSQL real desde un solo usuario; el consumidor no pre-crea roles; README/tests actualizados | 171eb28 |
| T2  | S2 | P0 | T1 | por asignar | Contexto de actor obligatorio fail-closed; anti-escalada en AddMember, InviteMember, AcceptInvitation, CreateRole, DeleteRole, Enable/DisablePermission, UpdateRolePermissions, SuspendMember, AssignRole, RevokeRole; owner/system protegidos sin depender de claves; chequeos dentro de tx/lock; tests de escalada por camino | 25261a0 |
| T3  | S2, S3, S8 | P0 | T2 | por asignar | Login rechaza compañía no activa; ValidateCompanyContext (sesión + usuario + membresía activa + compañía activa + permisos); revocación de sesiones en SuspendMember/RemoveMember y Suspend/ArchiveCompany; use cases de suspender/eliminar usuario con anonimización D41 y revocación D33; tests core+PG concurrencia | 5021fb3 |
| T4  | S3, S10 | P0 | T2 | por asignar | ChangePassword en UoW+lock (hash+revocación); VerifyEmail claim+update en una tx; ChangeActiveCompany revalida membership/company dentro del lock; retirado PgSessionRepository.update sin guard; tests concurrencia PG | 42a0abf |
| T5  | S4 | P0 | — | por asignar | D34 completo con política configurable y backoff progresivo; chequeo antes del KDF; contador atómico bajo lock; reset en éxito; error opaco; contrato rate-limit host documentado; tests unit+PG concurrencia | ccc826d |
| T6  | S5 | P0 | — | por asignar | Paquete de referencia ScryptPasswordHasher+CryptoTokenGenerator conformes a los contratos (params, salt, formato, tiempo constante, rehash, decoy, límites, concurrencia, CSPRNG y digest); README/ejemplos; tests | 5ce3fd4 |
| T7  | S6 | P0 | T2 | por asignar | PgAuditWriter + wiring de los eventos sensibles listados; aceptadas en tx y rechazos durables; sin secretos; correlación; retención/índices revisados; tests PG | 8a0e369 |
| T8  | S14 | P0 | — | por asignar | migrateSchema con tabla de versiones y advisory lock; migraciones forward transaccionales/idempotentes; 135-session-ending como migración; compat una versión atrás; migración settings/permisos; tests de upgrade con datos; nada destructivo automático | 4805399 |
| T9  | S7 | P1 | T8 | por asignar | Tabla+puerto idempotencia con alcance operation/company/actor, hash de payload, conflicto por datos distintos, atómica con la operación, expiración/limpieza, respuesta sin secretos; integrada en inviteMember, acceptInvitation, transferOwnership, revokeSession (+evaluar register/createCompany); tests concurrencia | 0f2006b |
| T10 | S8 | P1 | T8 | por asignar | RenameCompany, UpdateCompanySettings, UpdateUserSettings (VO cerrados, 4 KB, schemaVersion/migración, permisos, patch parcial bajo lock, persistencia jsonb); tests dominio/app/PG | 4118897 |
| T11 | S9 | P1 | T2 | por asignar | Persistir accepted_at/revoked_at/invited_by_user_id; revalidar roles y permisos del rol al reenviar y aceptar; rechazo de rol ajeno/eliminado; anti-apropiación de cuenta existente; duplicados; tests core+PG concurrencia | 8ce5344 |
| T12 | S10 | P1 | — | por asignar | Puerto COUNT especializado (active+suspended) + pending count; readCompanySeats sin hidratar; lock y maxUsers dentro del lock; índices; tests contrato+concurrencia PG; sin contadores materializados | 14228bb |
| T13 | S11, S12, S13 | P1 | T12 | por asignar | Diffs incrementales membership_role/role_permission; batch de memberships; N+1/redundancias; paginación; statement_timeout/transacción anidada explícita/retry transitorio/orden de locks; índices; EXPLAIN ANALYZE antes/después; tests | ed491a1 |
| T14 | S15 | P1 | T8, T9 | por asignar | Barridos configurables por lotes (sesiones vencidas/revocadas, invitaciones vencidas, challenges consumidos, idempotencia expirada, auditoría por antigüedad); tests; host-driven | ae7d3e5 |
| T15 | S12 | P1 | T2, T13 | por asignar | Resolución de permisos una vez por request; proyección/consulta agregada si hace falta; caché request-scoped opcional; guía de revocación multi-instancia; sin Redis; tests de no-stale | e93c940 |
| T16 | S19 | P1 | T1, T3, T10 | por asignar | createIdentityEngine real; DTOs de vista sin hashes; paginación; README raíz/paquetes y ejemplo; compat de versiones; public-api tests actualizados | e310c8d |
| T17 | S17 | P2 | T13 | por asignar | bench reproducible (core/postgres/full), escenarios 1k..1M, concurrencia/multi-instancia, métricas pedidas, configs no durables etiquetadas, antes/después | 39ec595 |
| T18 | S16 | P2 | — | por asignar | Documento integración SaaS y faltantes de inventory/contability/catalog (company_id, restricciones, tenant context) como features independientes; sin tocar otros motores | c3cee77 |
| T19 | S20 | P2 | — | por asignar | Documento futuras features (MFA, passkeys, OAuth/OIDC, SSO, sesiones por dispositivo, ABAC, outbox, caché distribuida, particionado, sharding, servicio) sin implementar | c3cee77 |
| T20 | S18, S21 | cierre | T1–T19 | por asignar | Suite consolidada de concurrencia/aislamiento/regresión, revisión independiente del candidato final, informe final (problemas, cambios API, pruebas, rendimiento antes/después, riesgos, limitaciones, PRs) | L35 |
| T21 | S22, S3 | P1 | T4, T8 | por asignar | SessionPolicy configurable (max 1..N, default 1, onLimit revoke-oldest/reject); Login bajo lock cuenta sesiones vivas y aplica la política; índice único parcial reemplazado por índice no único con migración; tests core+PG concurrencia (tope no superado; revoke-oldest y reject); etiqueta opcional de dispositivo en list-sessions; README | 6c83e7b |
| T22 | S11, S13, S18 | P0 | T13, T17 | por asignar | Corregir el deadlock intermitente 40P01 del bench mixto PostgreSQL (login con FOR UPDATE de usuario + auditoría con FKs a compañía vs operaciones de compañía con FOR UPDATE + FKs a usuario): lock-strength/orden consistente sin debilitar exclusión escritor-escritor, test de concurrencia real que lo reproduzca sin deadlock, suites de cupos/ownership/auditoría verdes, bench postgres 1k sin errores | a0c1e7b |
| T23 | S1, S3, S4, S9, S14, S18 | P0 | T22 | por asignar | Fixes críticos de la revisión independiente (jueces ciegos): contraseña >512 con error opaco/nombrado y sin excepción del hasher; último owner cuenta usuarios activos y se serializa con locks de compañía; Login toma lock de compañía antes del usuario y revalida membresía/compañía; RequestPasswordReset atómico (delete+insert bajo lock; índice único parcial si aplica); teardown borra idempotency_key; CreateCompany valida owner bajo lock de usuario; tests de concurrencia PG | 1ded58c |
| T24 | S2, S3, S6, S8, S12, S18, S19 | P1 | T23 | por asignar | Resto de la revisión: LeaveCompany revoca sesiones; ActorContext valida user activo (incluye emisor de invitación); guard de compañía activa en mutaciones + ReactivateCompany/ReactivateMember; DisablePermission idempotente; ChangePassword con lockout/auditoría; atomicidad update+audit en revocaciones de sesión y auditorías de rechazo faltantes; validación de correlationId <=200; tamaño settings alineado al check jsonb; LIVE_SESSION con issued_at <= now; docs/ports FOR NO KEY UPDATE y README | 9f93a85 |
| T25 | S1, S2, S3, S4, S6, S8, S18 | P0 | T24 | por asignar | Regresiones de la re-verificación del juez B: N1 revocación de sesión con clock stale (separar predicates live vs revocable); N2 carrera promoción owner vs SuspendUser (lock de todas las compañías del usuario + TransferOwnership valida target activo); N3 actor User activo en remove/suspend/transfer; N4 auditoría de rechazo de Accept sin FK de usuario no persistido; N5 errores de dominio en CreateCompany/Login con fila ausente; N6 ReactivateCompany con actor/permisos; JD-B-014 sin ramas autocommit (UoW requerido); overload legacy de RequestPasswordReset eliminado | 556ea10 |
| T26 | S3, S6, S17, S18, S19 | P0 | T25 | por asignar | Cierre de la re-verificación final: N7 bench memory adapter con listRevocableByUser/revocable semantics + README re-medido; N8 audit de rechazo por OwnershipError en AssignRole/AddMember; N9 README con cambios de API T1-T25; N10 runLockedWithCompanies requerido en el puerto UserUnitOfWork (sin fallback silencioso) | ad20c70 |

## Log

- **L1** (2026-12-15, pedido del humano): «Auditoría, corrección y optimización del motor Identity» —
  texto íntegro en la conversación; cada requisito queda citado sin resumir en S1–S21. Encabezado y principio
  textuales: «Completar, corregir y optimizar el motor Identity del repositorio "pazos-dev/engines",
  garantizando su seguridad, consistencia transaccional, escalabilidad, reutilización y preparación para
  producción en aplicaciones SaaS multiempresa.» «La arquitectura actual es válida. No se debe rediseñar
  innecesariamente ni introducir complejidad especulativa.» «Principio fundamental: seguridad y consistencia
  primero, rendimiento después, complejidad únicamente cuando esté justificada.»
- **L2** — Contraste con el código en `main` (`9e368df`) por 4 exploradores read-only (A: compañía/propietario
  y autorización; B: sesiones; C: D34/D43/auditoría/cripto/settings/invitaciones; D: postgres/cupos/migraciones/
  API). Ya resuelto y no se re-implementa: FKs compuestas D35 y uniques por tabla; sesión única (lógica +
  índice parcial) y login serializado por `FOR UPDATE` con re-chequeo de credencial (S4); guards de escritura
  de sesión (revoke/rotate/moveCompany); verificación de email y reset claim-first en tx; anti-oráculo en
  register; rehash en login; decoy tras puerto; tokens bearer con digest rápido; anti-escalada en
  AssignRole/RevokeRole/UpdateRolePermissions; validación de roles en AddMember/InviteMember; invariantes de
  owner en transfer/remove/leave/suspend; aceptación de invitación sin plaza nueva (D25) y single-use bajo
  lock; pending invitation count con expiración (S7); `MembershipInsertion` con ON CONFLICT (S19); gate de
  integración S20.
- **L3** — Gaps confirmados (diagnóstico): CreateCompany sin roles iniciales/validación de owner y sin test PG
  (S1 resuelto como "decisión de diseño" que la auditoría contradice); anti-escalada y actor activo ausentes
  en AddMember, InviteMember, AcceptInvitation, CreateRole, DeleteRole, Enable/DisablePermission y
  SuspendMember, con CreateRole/UpdateRolePermissions/DeleteRole/Enable/Disable fuera de UoW; protección de
  system/owner no independiente de permisos; ValidateSession/Refresh no verifican membresía ni compañía;
  Login/Validate/Refresh no bloquean compañía suspendida/archivada; no hay use cases de suspender/eliminar
  usuario ni revocación por suspensión de miembro/compañía; ChangePassword sin UoW; VerifyEmail sin UoW;
  `PgSessionRepository.update` sin guard fuera del puerto; D34 solo columnas; D43 inexistente; AuditWriter
  sin adaptador ni callers; cripto solo puertos (sin implementación real); settings sin casos de uso;
  invitaciones no persisten accepted_at/revoked_at/invited_by_user_id ni revalidan roles al aceptar/reenviar;
  readCompanySeats hidrata membresías con roles (sin puerto COUNT); reescrituras completas de
  membership_role/role_permission; sin paginación; sin migraciones versionadas (D42 incompleto); retención
  solo `closeExpiredByUser`; sin factory `createIdentityEngine` (doc-only); README raíz desactualizado; DTOs
  exponen tokenHash/passwordHash; sin bench de identity; RLS ausente (D35 diferido).
- **L4** — CodeGraph no está indexado para este repo (no hay `.codegraph/`): la exploración se hizo con
  grep/read sobre `main`. Si se quiere CodeGraph en las tareas, correr `codegraph init` en
  `/home/zero/Projects/contability/engines`.
- **L5** — Decisiones A1–A15 y tareas T1–T20 presentadas al humano el 2026-12-15; la implementación arranca
  solo con su aprobación. Orden sugerido de arranque: T1, T5, T6, T8 (sin dependencias) en paralelo lógico;
  luego T2/T3/T4/T7; después P1 y P2.
- **L6** (2026-12-15, textual): "si y con respecto a las sesiones activas poder colocar la opcion de uqe tenga
  dos en ves de comprar a 1 poder configurar 2 o 3 sesiones por ejempmo por si se quiere ver en el movil y la
  pc o por dispositivo" — el humano aprobó el plan y agregó el requisito S22: la política de sesiones vivas
  por usuario pasa a ser configurable (2 o 3, por ejemplo móvil y PC / por dispositivo). Reescribe el bullet
  afectado de S3, agrega A16 y la tarea T21; el resto del plan queda aprobado.
- **L7** — T1 cerrado (commit `171eb28`). `CreateCompany` recibe `{ name, slug?, ownerUserId, roles:
  RoleSeed[] }` con exactamente un `isOwner`; genera ids; valida owner activo (`OwnerUserNotFoundError`,
  `OwnerUserNotActiveError`); con `SeatLimitReader` exige `maxUsers >= 1` en la misma tx; inserta compañía,
  roles iniciales (owner `isSystem`), membership activa del owner y `membership_role` en un solo
  `unitOfWork.run`; devuelve `CompanyCreated` + `MemberJoined`. RED: core 591 pass / 13 fail, postgres 111
  pass / 4 fail; GREEN: core 604/604, postgres 115/115, lint y format exit 0. Desviaciones aceptadas: sin
  evento `RoleCreated` (`events.ts` fuera de superficies); README sin referencias a `CreateCompany`.
- **L8** — T5 cerrado (commit `ccc826d`). D34/A5: `LockoutPolicy { maxFailedAttempts, baseDelayMs,
  maxDelayMs }` con `DEFAULT_LOCKOUT_POLICY` (5 / 60_000 / 3_600_000), `LockoutRules`, campos
  `failedAttempts`/`lockedUntil` en `Credential`, puerto `recordFailedAttempt`/`resetLockout` con SQL atómico
  (no extiende mientras está bloqueado, cap por exponente), chequeo pre-KDF y re-chequeo dentro del lock de
  usuario, reset sólo en login completo, mismo `InvalidCredentialsError` para bloqueado/desconocido/clave
  mala. RED: core 266/300 (34 fallas) + 7 de aplicación; postgres 115/116. GREEN: core 633/633, postgres
  123/123, lint y format exit 0. Desviaciones/pendientes: README postgres e identity-engine.md aún dicen que
  `failed_attempts` no se escriben (docs fuera de superficie; se corrige en T16/T20); sin `lockCapMs` (tipo
  de tres campos); un bloqueado no paga KDF (tradeoff anti-DoS documentado, el timing revela bloqueo; rate
  limiting es del host); ChangePassword/ResetPassword no limpian el lock (expira por cap).
- **L9** — T6 cerrado (commit `5ce3fd4`). Nuevo paquete `@pazos-dev/identity-node`:
  `ScryptPasswordHasher` (scrypt async de `node:crypto`, `SCRYPT_PARAMETERS` del core N=2^15 r=8 p=1,
  salt 16 B, formato `scrypt$N$r$p$salt$hash`, `verify` con `timingSafeEqual` y params guardados,
  `needsRehash`, `decoyHash` sin caché, `MAX_PASSWORD_LENGTH=512`, cola FIFO de concurrencia acotada,
  `maxmem` explícito) y `CryptoTokenGenerator` (32 bytes CSPRNG base64url → token; sha-256 base64url →
  digest). RED 3 fallos; GREEN node 17/17, typecheck/build/lint/format exit 0; `pnpm install` agregó solo el
  importador del paquete. Nota: `TokenGenerator` no define helper de comparación (no se agregó).
- **L10** — T8 cerrado (commit `4805399`). Migraciones forward-only: `SCHEMA_MIGRATIONS` con checksums
  sha-256 (v1 = baseline 010..130 + 140; v2 = delta `135-session-ending`), `migrateSchema` con advisory lock por
  sesión, libro `schema_migration(version,name,checksum,applied_at)`, cada migración atómica con su fila,
  re-ejecución no-op, adopción legacy (con/sin 135), fail-closed por drift/versión desconocida/ledger
  malformado/forma parcial, sin side effects al importar; teardown incluye el ledger. RED: import sin export;
  GREEN postgres 133/133 (10 de migraciones nuevas), typecheck/lint/format exit 0. Desviación del plan: v1
  incluye 140 porque `140-security-audit` predata a 135; `createSchema` queda como creador legacy y
  `migrateSchema` adopta su resultado (`createSchema` + `migrateSchema` no-op).
- **L11** — T2 cerrado (commit `25261a0`). A2/A3: `ActorContext` fail-closed resuelto dentro de
  `CompanyUnitOfWork.runLocked` (permisos + membership + `rolePermissionKeys` crudos); errores nombrados
  `ActorContextRequiredError`, `ActorMembershipNotFoundError`, `ActorMembershipMismatchError`,
  `ActorMembershipInactiveError`, `ActorCompanyMismatchError`; anti-escalada en AddMember, InviteMember,
  CreateRole, UpdateRolePermissions, DeleteRole, Enable/DisablePermission y AssignRole/RevokeRole;
  AcceptInvitation revalida roleIds contra la compañía al aceptar; solo owner activo asigna/revoca rol owner
  o suspende/quita/degrada owners (`CompanyMemberships.suspend` nuevo, `AdminCannotChangeOwnerError`);
  invitaciones nunca prometen rol owner (`OwnershipRoleNotInvitableError`; "unless owner-issued" queda
  fail-closed hasta T11); rol owner no editable/borrable (`OwnershipRoleNotEditableError`/
  `OwnershipRoleNotDeletableError`); CreateRole/UpdateRolePermissions/DeleteRole/Enable/Disable/AssignRole/
  RevokeRole dentro de `runLocked`; `GetEffectivePermissions` acepta `RolePermissionReader` y devuelve
  membership + rolePermissionKeys. RED diferencial contra la base: 141 tests, 19 pass / 122 fail; GREEN core
  672/672, postgres 134/134, lint/format exit 0. Cambio de contrato público de los casos de uso (actor
  context) queda documentado para T16. Desviaciones: AcceptInvitation prohíbe rol owner al emitir (emisor no
  persistido hasta T11); EnablePermission compara claves crudas de roles (el set efectivo no contiene claves
  deshabilitadas, D21); Suspend/Remove/Transfer validan actor con la colección cargada e `InactiveActorError`.
- **L12** — T3 cerrado (commit `5021fb3`). A4: `ValidateCompanyContext` (sesión viva + usuario activo +
  `companyId` igual al de la sesión + compañía activa + membresía activa + permisos efectivos con
  `GetEffectivePermissions`); `ValidateSession` queda sesión+usuario; `Login` rechaza compañía inactiva y
  re-chequea usuario dentro del lock; `SuspendMember`/`RemoveMember` revocan sesiones del usuario en esa
  compañía (`SessionRepository.revokeByCompanyAndUser`) y `SuspendCompany`/`ArchiveCompany` todas las de la
  compañía (`revokeByCompany`) dentro del UoW; `ChangeActiveCompany` revalida compañía y membresía dentro del
  lock destino; nuevos use cases `SuspendUser`/`ReactivateUser`/`DeleteUser` bajo
  `UserUnitOfWork.runLocked` con anonimización D41, revocación D33 y protección de último owner vía
  `CompanyOwnerRoleReader` (host); `MembershipRepository.listByUser` nuevo; errores nombrados de contexto y
  ownership. RED core 579/689 (110 fallas); GREEN core 714/714, postgres 145/145, lint/format exit 0.
  Pendientes: índice de `session(company_id)` inexistente para `revokeByCompany` (T13); eventos
  `UserSuspended/Reactivated/Deleted` no agregados (`events.ts` fuera de superficie; devuelve
  `SessionRevoked`); `CompanyOwnerRoleReader` debe cablearlo el host (documentar en T16).
- **L13** — T4 cerrado (commit `42a0abf`). `ChangePassword` corre completo en
  `UserUnitOfWork.runLocked` (re-lee user/credential bajo lock, verifica actual, re-chequea identidad de
  credencial, guarda hash y revoca todas las sesiones en la misma tx); `VerifyEmail` hace `consumeOnce` +
  `verifyEmail` + save dentro de `runLocked` con reloj leído adentro; `ResetPassword` lee el reloj dentro del
  lock para la expiración del claim; `ChangeActiveCompany` ya revalidaba dentro del lock (sin cambios);
  eliminado `PgSessionRepository.update` sin guard y migrados tests a operaciones estrechas. RED: core
  714/720 (6 fallas), postgres 147/152 (5); GREEN core 720/720, postgres 152/152, lint/format exit 0.
  Cambio de firma: ChangePassword suma unitOfWork+users, VerifyEmail suma unitOfWork (documentar en T16).
- **L14** — T7 cerrado (commit `8a0e369`). A6/S6: `AuditEntry` gana `result`/`correlationId` opcionales y
  factories `accepted`/`rejected`; migración v3 `audit-context` (`result`, `correlation_id` + índice);
  `PgAuditWriter` inserta en `security_audit` (changes jsonb array); auditoría cableada en Login (éxito en tx;
  fallo y lockout durables fuera), Reset/ChangePassword, revocaciones y lifecycle, ChangeActiveCompany,
  CreateCompany, miembros, usuarios, compañía, roles/permisos, transferencia, invitaciones y denegaciones de
  actor/escalada/ownership (fuera de la tx rechazada); sin secretos. RED core 720/743 (23 fallas); GREEN core
  743/743, postgres 158/158, lint/format exit 0. Cambios de API: `audit`/`correlationId` opcionales en casos de
  uso + `clock` requerido en ReactivateUser/CreateRole/DeleteRole/RevokeRole/EnablePermission/
  DisablePermission (documentar en T16). Nota: `createSchema` solo crea v2 de `security_audit`; `migrateSchema`
  aplica v3 (los helpers de test corren `createSchema` + `migrateSchema`).
- **L15** — T21 cerrado (commit `6c83e7b`). S22/A16: `SessionPolicy { maxActiveSessionsPerUser >= 1
  (default 1), onLimit: "revoke-oldest" | "reject" }` con `DEFAULT_SESSION_POLICY` (1, revoke-oldest =
  comportamiento previo), `InvalidSessionPolicyError`/`SessionLimitReachedError`/
  `InvalidSessionDeviceLabelError`; Login (policy como argumento final opcional) barre vencidas, cuenta vivas
  con `SessionRepository.countLiveByUser` y aplica la política bajo el lock de usuario (revoke-oldest revoca
  las más viejas incluyendo bajar el tope; reject lanza error sin escribir); `deviceLabel` opcional en
  Session/Login/ListSessions (columna `device_label` con check 1..100 y trim) sin hardware binding;
  migración v4 `concurrent-sessions` (drop `session_single_live_uk`, crea `session_live_idx` no único parcial,
  agrega `device_label`) preservando baseline v1 y adopción legacy. RED: exports nuevos + ledger v3-only +
  índice único; GREEN core 753/753, postgres 164/164, lint/format exit 0. Pendiente menor:
  `ChangeActiveCompany` construye una `Session` nueva y pierde `deviceLabel` en la instancia devuelta (la fila
  persiste bien) — anotado para T16.
- **L16** — T9 cerrado (commit `0f2006b`). S7/A7: puerto `IdempotencyStore` con claim atómico
  (acquired/replay/conflict por `request_hash`), fingerprint SHA-256 canónico, TTL (`IDEMPOTENCY_TTL_MS`),
  errores nombrados `IdempotencyError`; `PgIdempotencyStore` con `insert ... on conflict do nothing` +
  `select ... for update`, re-adquisición de claves expiradas; migración v5 `idempotency_key` (unique
  `(operation, company_id, actor_id, key_hash)`, `request_hash`, `result` jsonb seguro, created/expires,
  índice por `expires_at`); cableado con `idempotencyKey` opcional en InviteMember (replay `token: null`),
  AcceptInvitation (sin re-emitir token de verificación), TransferOwnership, RevokeSession
  (`RevokeSessionOutcome` seguro) y CreateCompany (claim antes de generar ids); Register evaluado y diferido
  (documentado en register.ts: fingerprint requeriría digest del password; duplicado ya colapsado). RED:
  core idempotencia + public-api, postgres v5/public-api; GREEN core 765/765, postgres 175/175, lint/format
  exit 0. Cambios de API: `InviteMemberResult.token` pasa a `string | null`, `RevokeSessionOutcome`, campos
  opcionales `idempotencyKey`. Limpieza batch de claves expiradas queda en T14.
- **L17** — T10 cerrado (commit `4118897`). S8/A8: nuevos casos de uso `RenameCompany` (permiso
  `identity.company.settings.write` con `Authorization.require` dentro del lock), `UpdateCompanySettings` y
  `UpdateUserSettings` (autoservicio self-only) con patch parcial sobre VO `CompanySettings`/`UserSettings`,
  claves cerradas, tope 4KB, `schemaVersion` actual 2 con cadena de migración v1→v2 y rechazo nombrado de
  versiones futuras; `Company.rename()` usa la regla de nombre existente; D15 (name columna, nunca en jsonb);
  puertos estrechos `findSettings`/`updateName`/`updateSettings` en CompanyRepository y UserRepository con
  persistencia jsonb (dominio `identity_settings`) en Postgres; auditoría accepted/denied cableada; acciones
  `company.renamed`/`company.settings_updated`/`user.settings_updated`. RED: exports faltantes, migración 1→2,
  `withPatch`, `Company.rename`, TS2420 en repos; GREEN core 782/782, postgres 184/184, lint/format exit 0. Sin
  migración de esquema (columnas ya existían). Sin evento de dominio nuevo (events.ts fuera de superficie;
  T16).
- **L18** — T11 cerrado (commit `8ce5344`). S9/D25/D40: Invitation gana `invitedByUserId`/`acceptedAt`/
  `revokedAt` validados y persistidos (columnas ya existían; el repo ahora las lee/escribe;
  `invited_by_user_id` = actor emisor/resend); InviteMember rechaza pendiente duplicada por email normalizado
  (`InvitationAlreadyPendingError`) y vence pendientes viejas; ResendInvitation/RevokeInvitation exigen actor
  (contexto + puertos de resolución) dentro del lock y revalidan roles/ownership/escalada antes de revocar;
  AcceptInvitation revalida bajo lock: rol owner prohibido, roles existentes de la compañía, membresía activa y
  permisos vigentes del emisor persistido (`InvitationInviterNotEligibleError`), cuenta existente
  suspendida/eliminada rechazada (`InvitationRecipientNotActiveError`) sin tocar credenciales/tokens/sesiones/
  verificación; onboarding de usuario nuevo intacto (challenge verify_email; accept no consume asiento D25).
  Migración v6: limpieza determinística de pendientes vencidas y duplicadas (se conserva la más reciente,
  anteriores `revoked`) + índice único parcial `invitation_pending_email_uk`. RED core 783/798 (15), postgres
  183/190 (7); GREEN core 798/798, postgres 191/191, lint/format exit 0. Cambios de API: Resend/Revoke suman
  actor + puertos; AcceptInvitation suma owners/companyPermissions/catalog;
  `InvitationRepository.findPendingByEmail`.
- **L19** — T12 cerrado (commit `14228bb`). S10/A9: puertos `SeatUsageQueries.countOccupied(companyId)`
  (SELECT count(*) ... status in ('active','suspended')) y `MembershipExistenceReader.existsByCompanyAndUser`;
  `readCompanySeats` usa solo `SeatLimitReader` + los dos COUNT readers (sin `listByCompany` ni conteo en
  memoria); AddMember/InviteMember/AcceptInvitation cableados; `PgSeatUsageQueries`/
  `PgMembershipExistenceReader` en packages/postgres; sin migración v7 (membership_company_status_idx e
  invitation_pending_idx ya cubren; test de índices existente); lock ordering y coordinación de maxUsers bajo
  el mismo lock documentados en ports/seat-usage/pg unit-of-work. RED: core fallas (listByCompany seguía
  llamándose), postgres import faltante; GREEN core 800/800, postgres 193/193, lint/format exit 0.
  Pendiente: cambios de plan son responsabilidad del host (documentado, sin use case de update de plan).
- **L20** — T13 cerrado (commit `ed491a1`). S11+S13/A13 (S12 queda en T15): `PgMembershipRepository.update` y
  `PgRoleRepository.update` hacen diff incremental de `membership_role`/`role_permission` (delete de
  removidos + insert de agregados, preservando filas intactas); `persistChangedMemberships` ordenado y
  secuencial; `ListSessions` paginado determinístico (`issuedAt desc, id desc`;
  `DEFAULT_SESSION_PAGE_LIMIT=20`, `MAX=100`, `SessionListingError`); `listActiveByUser` sin page sigue
  completo para usos internos; migración v7 `query-indexes`: `session_company_live_idx (company_id, user_id)`
  parcial live y `role_permission_permission_idx (permission_key, company_id, role_id)`; `PgDatabase` con
  `statement_timeout`/`lock_timeout` locales opcionales, errores clasificados (timeout/transient/config),
  retry acotado opt-in solo en `PgPermissionRepository.apply`, política explícita de transacción anidada
  (join sin savepoint, documentada y testeada), release de conexión en commit/rollback/throw, orden de
  locks `company -> user -> session/credential/challenge` documentado + test de concurrencia. EXPLAIN
  (ANALYZE, BUFFERS) con datos sembrados: `role_permission` por `permission_key` 1.381ms/Seq Scan →
  0.140ms/Bitmap Index Scan; `revokeByCompany` 28.013ms Seq Scan (76k filtradas) → 11.998ms Bitmap Index
  Scan; listado paginado top-N 0.513ms; seat count sin cambio (índice existente). RED core 800/801, postgres
  tests nuevos; GREEN core 804/804, postgres 210/210, lint/format exit 0.
- **L21** — T14 cerrado (commit `ae7d3e5`). S15/A14: módulo `application/maintenance` con casos de uso
  `PurgeEndedSessions`, `PurgeExpiredInvitations`, `PurgeConsumedChallenges`, `PurgeExpiredIdempotencyKeys`,
  `PruneSecurityAudit` y `PurgeDeletedAccountSecrets`; config validada (retención ms, batch con límites,
  `DEFAULT_MAINTENANCE_BATCH_SIZE`, Clock → cutoff) y errores nombrados `MaintenanceError`; puerto
  `MaintenanceStore` y resumen seguro `{ deleted }`; `PgMaintenanceStore` borra por ctid en lotes con límite
  parametrizado y transacción por llamada; `PurgeDeletedAccountSecrets` limpia credenciales/challenges/sesiones
  de usuarios `deleted` preservando usuario anonimizado e historial (D41); migración v8 `maintenance-indexes`
  (`session_maintenance_idx`, `invitation_maintenance_idx`, `identity_challenge_maintenance_idx`,
  `security_audit_occurred_at_idx`, `user_deleted_idx`). RED: exports faltantes + migración [1..7]; GREEN core
  808/808, postgres 218/218, lint/format exit 0. Notas: `PurgeDeletedAccountSecrets` purga inmediato sin esperar
  cutoff; `PurgeExpiredInvitations` usa `coalesce(accepted_at, revoked_at, expires_at) < cutoff` (no toca
  pendientes válidas).
- **L22** — T15 cerrado (commit `e93c940`). S12: `EffectivePermissionReader` (proyección agregada de una
  sola consulta SQL: membership_role → role_permission → permission menos company_disabled_permission,
  company_id en todos los joins, respeta retired y claves deshabilitadas) + `PgEffectivePermissionReader`;
  `GetEffectivePermissions.executeWithReader` (3→1 round trips) y `ValidateCompanyContext.executeWithReader`
  (6→4) conservando `execute` legacy; `RequestScope` (memoización por petición por token/compañía y por
  compañía/usuario, sin caché entre peticiones ni estado de módulo; cada scope nuevo re-lee, revocación y
  cambios de permisos visibles de inmediato); `SyncPermissions` documentado idempotente para despliegues
  mixtos; requisitos de invalidación si el host agrega caché entre peticiones documentados en código; sin
  Redis. RED core 807/814 (7), postgres 217/219 (2); GREEN core 819/819, postgres 220/220, lint/format
  exit 0.
- **L23** — T16 cerrado (commit `e310c8d`). S19/A12: `createIdentityEngine({ports, config})` real en core
  (métodos atados a todos los casos de uso públicos, sin contenedor ni estado de módulo; el bundle incluye
  maintenance); `SessionView`/`InvitationView` redactados (sin tokenHash/passwordHash; tokens crudos sólo al
  crear) con `toView()`; `ChangeActiveCompany` preserva `deviceLabel`; `ListSessions` es la única lista expuesta
  y paginada; READMEs reescritos (raíz: estado real, quickstart con factory + adapters Postgres + migrateSchema
  + cripto de referencia + frontera authn/authz/entitlement + `SessionPolicy` + cambios de API T1–T15; core;
  postgres sin claims viejos; node); public-api core suma `createIdentityEngine`. RED core 774/828 (54); GREEN
  core 834/834, postgres 220/220, node 17/17, lint/format exit 0.
- **L24** — T17 cerrado (commit `39ec595`). S17: suite `engines/identity/bench` (paquete workspace
  `identity-bench`) con runners separados core / postgres / full (core+postgres+cripto real) / crypto y métricas:
  ops/s, p50/p95/p99, CPU, memoria, queries por operación (instrumentación por AsyncLocalStorage), conexiones,
  lock waits muestreados, error rate, tamaño de DB y costo cripto; escenarios parametrizables (users 1k..1M,
  companies, shape una-empresa-muchas / muchas-empresas-pocas, concurrency, instances con pools separados);
  setup/teardown de bases descartables; README con comandos exactos y mediciones reales a 1k y 10k (core 3.846
  ops/s @1k; postgres durable 351.7 ops/s @1k y 290.1 @10k; full 1k con scrypt real login/register p50 ~247ms;
  crypto scrypt 4.1 ops/s, token issue 93k ops/s), 100k/1M documentados como escenarios ejecutables NO medidos
  (sin estimaciones); configuración durable (fsync/synchronous_commit on) y etiquetado NO DURABLE si se detectara.
- **L25** — Hallazgo de T17: deadlock intermitente SQLSTATE 40P01 en la corrida mixta PostgreSQL 1k (1 error
  de login / 1200, 0.08%; dos corridas siguientes con 0 errores). Causa esperada: login toma `FOR UPDATE` sobre
  la fila de usuario (`UserUnitOfWork`) y las operaciones de compañía toman `FOR UPDATE` sobre la fila de
  compañía (`CompanyUnitOfWork`); la auditoría aceptada dentro de la transacción inserta en `security_audit`
  con FKs a user y company (KEY SHARE en la otra fila) → ciclo user→company vs company→user. Se abre T22 (P0,
  bloqueante de cierre) para reproducir con test de concurrencia real, corregir con lock-strength/orden
  consistente (p.ej. `FOR NO KEY UPDATE` en locks que no cambian claves, verificado contra la matriz de locks
  de PostgreSQL) sin debilitar exclusión escritor-escritor, y re-verificar el bench postgres 1k sin errores.
- **L26** — T22 cerrado (commit `a0c1e7b`). Causa confirmada con test determinístico (40P01 pre-fix): lock
  de usuario (login) + inserción de auditoría con FK a compañía vs lock de compañía (operación de compañía) +
  FK de auditoría a usuario. Fix: `COMPANY_LOCK_SQL` y `USER_LOCK_SQL` pasan de `FOR UPDATE` a
  `FOR NO KEY UPDATE` (sigue serializando escritor-escritor contra `FOR NO KEY UPDATE`/`FOR UPDATE`, pero
  `KEY SHARE` de los FK ya no cierra el ciclo); orden company → user → session/credential/challenge y fuerza
  de locks documentados en unit-of-work/user-unit-of-work. Tests: `lock-strength.test.mjs` (ciclo determinístico,
  regresión mixta Login+RenameCompany auditado sobre varias rondas/filas sin 40P01, serialización explícita de
  dos runLocked sobre la misma compañía y mismo usuario, assert de las constantes); `login-concurrency`
  actualizado. RED: 3/4 fallas (40P01 determinístico + 3x40P01 en la mixta + constante vieja); GREEN core
  834/834, postgres 224/224, lint/format exit 0; bench postgres 1k x4 corridas limpias (0 errores, 372.7–386.2
  ops/s); README del bench conserva la observación y registra el fix. Nota: un teardown del bench (DROP DATABASE
  ... WITH FORCE) devolvió 57P01 una vez tras imprimir resultados 0-error (carrera de cierre de pool en
  pg-runner, fuera de superficie; no reproducible en las 4 corridas siguientes).
- **L27** — T18 y T19 cerrados (commit `c3cee77`). T18/S16: `engines/identity/docs/integration-saas.md`
  (contrato host-identidad: ValidateCompanyContext → compañía activa → membresía → autorización/permisos
  efectivos → plan/entitlements → límites → contexto por motor; regla autorización AND entitlement;
  responsabilidades del host fuera de identity: entitlements, pagos/facturación fuera, rate limiting, maxUsers
  bajo lock, SessionPolicy/LockoutPolicy, idempotencia, mantenimiento, CompanyOwnerRoleReader,
  catálogo/syncPermissions, auditoría; resumen de cambios de API T1–T15; auditoría read-only de
  inventory/contability/catalog con evidencia y 5 features independientes propuestas; sin tocar otros motores).
  T19/S20: `engines/identity/docs/future-features.md` (MFA, passkeys/WebAuthn, OAuth2/OIDC, SSO, sesiones por
  dispositivo, ABAC, outbox, caché distribuida, particionado, sharding, servicio: impacto, prerrequisitos,
  riesgos y recomendación; sin infraestructura distribuida sin decisión). README de identity con enlaces. Sin
  cambios de código; lint/format exit 0.
- **L28** — Revisión independiente final (dos jueces adversariales ciegos, jd-judge-a/jd-judge-b) sobre
  main..HEAD. Hallazgos CRÍTICOS confirmados y reproducidos: (1) contraseña >512 sale como
  PasswordHasherError/500 en login/register/change/reset y rompe el error opaco del login (oráculo de cuenta
  bloqueada); (2) la protección de último owner en SuspendUser/DeleteUser cuenta membresías owner activas sin
  mirar el estado del usuario y sin lock de compañía (dos owners eliminados en secuencia → compañía sin owner
  usable; carrera con RemoveMember/LeaveCompany/TransferOwnership); (3) Login no toma lock de compañía y
  puede insertar sesión tras SuspendMember/RemoveMember/SuspendCompany; (4) RequestPasswordReset hace
  delete+insert en autocommit → dos challenges vivos de reset; (5) teardown/dropSchema no borra
  idempotency_key → migrateSchema posterior falla 42P07; (6) CreateCompany valida owner activo sin lock de
  usuario. WARNINGs: LeaveCompany sin revocación de sesiones; ActorContext no valida User activo (tampoco
  emisor de invitación); mutaciones de compañía no rechequean company activa; DisablePermission no idempotente;
  ChangePassword sin lockout/auditoría; revocaciones de sesión update+audit no atómicas y auditorías de
  rechazo faltantes; correlationId >200 revienta el INSERT; VO de settings mide JSON compacto vs jsonb con
  espacios; LIVE_SESSION sin issued_at <= now; docs/ports aún dicen FOR UPDATE y README con ejemplo inválido.
  Se abren T23 (críticos) y T24 (resto) antes del cierre.
- **L29** — T23 cerrado (commit `1ded58c`). Fixes críticos de la revisión: `MAX_PLAIN_PASSWORD_LENGTH=512` y
  `PasswordTooLongError` en Register/ChangePassword/ResetPassword, Login rechaza oversized con el mismo
  `InvalidCredentialsError` opaco antes de tocar usuario/hasher; invariantes de owner con usuarios activos
  (`CompanyMemberships.inactiveUserIds` + `PgMembershipRepository.inactiveUserIdsByCompany`);
  SuspendUser/DeleteUser bloquean compañías afectadas en orden ordenado antes de la fila de usuario
  (`runLockedWithCompanies`) y recuentan bajo locks (retry si cambió el conjunto); Login toma lock de compañía
  `FOR NO KEY UPDATE` antes del usuario y revalida membresía+compañía dentro; RequestPasswordReset atómico bajo
  lock + migración v9 `challenge-single-live` con índice único parcial `identity_challenge_live_uk (user_id,
  purpose) where consumed_at is null`; teardown/dropSchema incluye `idempotency_key` (`MIGRATION_TABLES`) y
  todas las tablas de migraciones; CreateCompany valida owner bajo `FOR NO KEY UPDATE` (`runWithLockedUser`);
  export `MAX_PLAIN_PASSWORD_LENGTH`. RED core 835/845 (10), postgres 226/234 (8); GREEN core 845/845, postgres
  234/234, lint/format exit 0.
- **L30** — T24 cerrado (commit `9f93a85`). Warnings/suggestions de la revisión: LeaveCompany revoca sesiones
  de la compañía dentro del lock; `resolveActorContext` exige User activo (incluye revalidación del emisor en
  AcceptInvitation); guard `requireActiveCompany` en todas las mutaciones con alcance de compañía (20 archivos;
  `CompanyNotActiveError` + auditoría de rechazo durable); nuevos `ReactivateCompany` y `ReactivateMember`
  (domain.reactivate, actor/permisos/ownership, audit, factory + public API); `DisablePermission` idempotente
  (claves crudas de rol); `ChangePassword` con D34 lockout/reset atómico + auditoría;
  Logout/RevokeSession/RevokeAllSessions con revocación + auditoría en la misma unidad de trabajo y auditorías
  de rechazo en invitaciones/change/reset; `AuditEntry` valida `correlationId` 1..200; tamaño de settings
  alineado al texto jsonb de PostgreSQL; `LIVE_SESSION` con `issued_at <= $2`; puertos/READMEs corregidos a
  `FOR NO KEY UPDATE` (razón T22) y ejemplo de migración válido. RED suites T24: core 0/12 + reactivación
  faltante, postgres 0/9 + exports; GREEN core 863/863, postgres 246/246, node 17/17, lint/format exit 0.
- **L31** — Re-verificación independiente (jueces A y B sobre commits T22–T24): A declaró los 5 hallazgos
  verificados como corregidos. B verificó como Fixed JD-B-001, 003, 004, 005, 006, 008, 009, 010, 011, 012,
  013, 015 y 017; reportó bloqueantes/regresiones nuevos: N1 (CRÍTICO) la revocación de sesión puede saltarse con
  un Refresh concurrente por el predicado `issued_at <= now` añadido en T24 (RevokeSession/SuspendMember/
  SuspendCompany/RevokeAll/ChangePassword con clock stale fallan y la fila sigue viva); N2 (CRÍTICO)
  `TransferOwnership` puede promover a un usuario suspendido porque SuspendUser/DeleteUser bloquean solo
  compañías donde el target ya es owner; N3 (CRÍTICO) un actor con User suspendido sigue operando
  remove/suspend/transfer (esas rutas solo chequean membership); N4 (WARNING) la auditoría de rechazo de
  AcceptInvitation referencia un user creado en la tx revertida (FK 23503 enmascara el error original); N5
  (WARNING) los lock helpers devuelven UserNotLockableError/CompanyNotLockableError en vez de
  OwnerUserNotFoundError/CompanyContextError en CreateCompany/Login con fila ausente; N6 (WARNING)
  ReactivateCompany sin actor/permisos; residuales JD-B-014 (ramas sin UoW en Logout/RevokeSession/
  RevokeAllSessions) y JD-B-004 (overload legacy 6-arg de RequestPasswordReset). Se abre T25 (P0) y se repite la
  verificación.
- **L32** — T25 cerrado (commit `556ea10`). Regresiones de la re-verificación corregidas: N1 predicates
  separados (`LIVE_SESSION` con `issued_at <= $2` para lecturas/conteo/listado; `REVOCABLE_SESSION` sin él para
  revoke/close/rotate + `listRevocableByUser`) con revocación funcionando ante clock stale posterior a Refresh;
  N2 `SuspendUser`/`DeleteUser` bloquean TODAS las compañías de las membresías del usuario (ordenadas,
  re-lectura con retry) y `TransferOwnership`/`AssignRole` owner/`AddMember` con rol owner validan
  `targetUser.isActive` dentro del lock; N3 `CompanyMemberships` rechaza actores con User inactivo en
  remove/suspend/reactivate/transfer/leave; N4 la auditoría rechazada de AcceptInvitation ya no referencia el
  user creado en la tx revertida; N5 CreateCompany/Login traducen errores de lock a `OwnerUserNotFoundError`/
  `CompanyContextError`; N6 `ReactivateCompany` exige actor + permiso `identity.company.settings.write` u owner
  activo + audit; Logout/RevokeSession/RevokeAllSessions exigen `unitOfWork` (sin rama autocommit); eliminado
  el overload legacy 6-arg de RequestPasswordReset. RED core 860/873 (13), postgres 244/256 (12); GREEN core
  873/873, postgres 256/256, lint/format exit 0.
- **L33** — Re-verificación del juez B sobre T25: los 8 ítems pedidos (JD-B-002/N2, JD-B-007/N3, JD-B-014,
  JD-B-004 residual, N1, N4, N5, N6) quedaron Fixed con evidencia y tests. Nuevos hallazgos: N7 (CRÍTICO)
  bench/src/memory.mjs no implementa listRevocableByUser ni la semántica revocable T25 → revoke-session del bench
  core falla 100% y README del bench quedó desactualizado; N8 (WARNING) AssignRole/AddMember no auditan
  rechazos por OwnershipError; N9 (SUGGESTION) README sin cambios de API de T25; N10 (WARNING)
  runLockedForUser cae a runLocked solo-usuario si un adaptador custom no implementa runLockedWithCompanies
  (método opcional del puerto) → la garantía de ownership race no puede depender de un método opcional. Se abre
  T26 (P0) para cerrarlos.
- **L34** — T26 cerrado (commit `ad20c70`). N7: bench memory adapter con `listRevocableByUser`, semántica live
  vs revocable (cierre de vencidas) y `runLockedWithCompanies`; README del bench re-medido (core 1k 3114.8
  ops/s, postgres 1k 361.2, core 10k 730.7, postgres 10k 296.3, full 1k 38.1; 100k/1M siguen sin medir);
  `revoke-session` 12/12 sin errores. N8: AssignRole/AddMember auditan rechazos por `OwnershipError` como
  entradas rechazadas durables. N9: README de identity actualizado (cambios de API T1–T25: UoW obligatorio en
  Logout/RevokeSession/RevokeAllSessions, sin overload legacy de RequestPasswordReset, ReactivateCompany con
  actor, `listRevocableByUser`, `runLockedWithCompanies` requerido; estado al día). N10:
  `runLockedWithCompanies` REQUERIDO en `UserUnitOfWork` (sin fallback a `runLocked`; fakes/adapters/tests
  actualizados; tests de camino con company lock y fail-closed). Fix menor del padre: README postgres línea de
  predicates live vs revocable. RED core 874/877 (3) + bench revoke-session 12/12 errores; GREEN core 877/877,
  postgres 256/256, node 17/17, bench 0 errores, lint/format exit 0.
- **L35** — T20 cerrado (cierre). Verificación final: `pnpm check` del monorepo exit 0 (identity core 877/877,
  identity postgres 256/256, identity node 17/17, contability core 397, inventory core 502 + postgres 242,
  adapter-postgres 29, catalog OK), `pnpm lint` exit 0 (solo warnings max-lines preexistentes), `pnpm format:check`
  exit 0. Revisión independiente: dos jueces adversariales ciegos sobre main..HEAD con dos rondas de corrección
  (T23 `1ded58c` críticos; T24 `9f93a85` warnings; T25 `556ea10` regresiones N1-N6; T26 `ad20c70` N7-N10) y
  re-verificación final del juez B: todos los hallazgos Fixed, sin regresiones nuevas, veredicto merge-ready.
  Bench final: core 1k 3114.8 ops/s, postgres 1k 361.2, core 10k 730.7, postgres 10k 296.3, full 1k 38.1,
  crypto scrypt 4.1 ops/s (100k/1M sin medir, documentados). Entrega: rama `feat/identity-production-hardening`
  (52 commits, 297 archivos, +37626/-1915 sobre main) en `.worktrees/identity-hardening`; sin push ni PR (decisión
  del humano). La rama acumulada no es candidata válida de revisión nativa RDD (límite de presupuesto de lentes):
  trocear en PRs por tarea/bloque y correr la revisión nativa por slice antes de mergear.
