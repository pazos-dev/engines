# Servicios transversales del host

Documento de sesión de la tarea T12 del plan maestro `odd/tasks/erp-modular.md`: servicios del host
(fuera de los motores de este monorepo) que atraviesan el ERP: Documents, adaptador fiscal,
Reporting, notificaciones, observabilidad, backups, rate limiting y administración SaaS. Estado: plan
escrito; sin implementación en este monorepo.

## Cómo retomar

- Tarea **T12** · Spec **S14** (y D11, D15 del plan maestro) · Fase 3+ según servicio · depende de T2.
- Superficie: repositorio/servicio del host. No es un motor dentro de este monorepo; los motores
  consumen estos servicios por puertos/contratos, nunca importando su código.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: los del repositorio del host; aquí solo se mantiene el contrato/plan.

## Specs

- **S14** — Qué no es motor todavía:
  > "No todos estos bloques tienen que convertirse en motores independientes. Algunos son módulos del
  > host o servicios de infraestructura."
  > "**Reporting — Informes** ... Módulo de consultas del host inicialmente"
  > "**Documents — Gestión documental** ... Servicio transversal"

## Decisiones heredadas del plan maestro

- **D11** — Adaptador fiscal como puerto del host inyectado en Billing: `FiscalPort` con solicitud de
  emisión y consulta; estados `solicitando/emitida/rechazada`; número y CAE pueden venir del
  organismo; timeout se reconcilia consultando. País y régimen fiscal del primer adaptador se deciden
  antes de fase 3.
- **D15** — Reporting son vistas SQL del host que cruzan schemas (patrón D6/D17, paginación por
  cursor, sin escritura); Documents es servicio transversal de archivos (object storage);
  notificaciones, observabilidad, backups, rate limiting y administración SaaS son del host.
- **D1** — El host compone; los servicios se consumen por puerto/contrato, sin imports de motores.

## Servicios y alcance

### Documents (object storage)

- Almacenamiento de objetos con URLs firmadas: facturas PDF, fotos de equipos, certificados,
  adjuntos y documentos comerciales.
- Metadatos por tenant (`company_id`), referencia opaca de origen (documento de Billing, evidencia de
  Warranty, orden/adjunto de WorkOrder), tipo, tamaño, hash; los motores guardan solo ids opacos,
  nunca binarios.
- Aislamiento por tenant en buckets/prefijos/credenciales; cuotas de almacenamiento informadas al
  host para `UsageLimit`.

### Adaptador fiscal (por país)

- Implementa el `FiscalPort` que Billing inyecta: solicitud de emisión, consulta por clave/número,
  reconciliación de solicitudes en vuelo tras timeout.
- Responsabilidades: numeración/CAE del organismo (ARCA/AFIP u otro según país), reintentos e
  idempotencia de la solicitud, registro de respuesta cruda, consulta de estado por número/clave.
- El adaptador real del primer país se implementa cuando se decida país y régimen (abierto); antes,
  Billing testea con doble del puerto y adaptador manual/stub.

### Reporting (informes)

- Vistas SQL del host que cruzan schemas de los motores con paginación por cursor (patrón D6/D17), sin
  escritura; nunca pantallas que compongan motor por motor.
- Consultas: estadísticas de ventas, rentabilidad, rotación de inventario, rendimiento de la empresa,
  saldos derivados si Treasury lo delega (ver `engines/treasury/odd/tasks/treasury.md`).
- Respeta RLS/tenant; sin cargar datos de más de una empresa.

### Notifications

- Correo, WhatsApp y avisos internos disparados por eventos del outbox (o jobs del host): envíos de
  comprobantes, garantías, reclamos, alertas de stock, invitaciones; plantillas y reintentos del
  proveedor.

### Observability

- Logs, métricas, trazas y seguimiento de errores con tenant/empresa como atributo; correlación por
  documento/lineage/trabajo; alertas operativas.

### Backups y recuperación

- Copias de PostgreSQL y object storage con política definida y **prueba de restauración** periódica;
  documentación de RPO/RTO.

### Rate limiting

- Cuotas por empresa (y por usuario si aplica) para evitar que una empresa sature el servicio de las
  demás; respuesta clara al host; integrado con `UsageLimit`.

### Administración SaaS

- Gestión de empresas, suscripciones, incidencias y soporte (cercano a T11 pero como backoffice
  operativo); auditoría de acciones administrativas.

## Tasks

- **T12.1** · S14 · host · `docs(infra): define documents service contract` — contrato de Documents:
  metadatos, URLs firmadas, referencias opacas desde Billing/Warranty/WorkOrder, aislamiento y cuotas;
  implementación base de object storage en el host.
- **T12.2** · S14 · host · `feat(fiscal): add fiscal port adapter and reconciliation` — contrato del
  `FiscalPort`, adaptador del país decidido o stub/manual, máquina de reconciliación por consulta;
  tests con respuestas/timeouts simulados.
- **T12.3** · S14 · host · `feat(reporting): add host sql views and cursors` — vistas SQL de
  reporting cross-schema con paginación por cursor y tests de aislamiento; ventas, rentabilidad,
  rotación y rendimiento.
- **T12.4** · S14 · host · `feat(notifications): add notification delivery from outbox` — correo,
  WhatsApp y avisos internos con plantillas, reintentos y registro de envío.
- **T12.5** · S14 · host · `feat(ops): add observability, backups, rate limiting and saas admin` —
  métricas/trazas con tenant, política de backups con prueba de restauración, rate limiting por
  empresa y backoffice de administración SaaS.

## Verificación

Tests de contrato de cada servicio en el host, aislamiento entre empresas, manejo de reintentos y
reconciliación fiscal con simulaciones de timeout, y prueba de restauración de backups documentada;
gates del host.

## Abiertos (cerrar antes de la fase correspondiente)

- País y régimen fiscal del primer adaptador (bloquea la emisión real; D11).
- Proveedores de notificaciones (correo/WhatsApp) y plantillas.
- Si Reporting vive solo como vistas SQL del host o también como servicio/API paginada.
- Política de retención/borrado de documentos y backups; RPO/RTO y frecuencia de prueba de
  restauración.
- Límites de rate limiting por empresa y por plan.
- Si Treasury delega su vista de saldo derivado a Reporting.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T12.
