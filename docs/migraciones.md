# Migraciones versionadas

Contrato transversal para que cada adaptador PostgreSQL sea dueño de la evolución de su schema, con
migraciones en el repo, runner idempotente y verificación desde cero. Refina D17 de
`odd/tasks/erp-modular.md`. Ver también `docs/multiempresa.md` (RLS se declara en migraciones) y
`docs/saas-contracts.md` (las semillas de negocio no son migraciones).

## 1. Propiedad

- Cada paquete `*-postgres` es dueño de su schema y de sus migraciones; el SQL vive en el repo, en
  `engines/<motor>/packages/postgres/migrations/`.
- Un adaptador no toca el schema de otro motor.
- El host coordina la ejecución (decide qué adaptador migra y cuándo), pero no posee ni edita las
  migraciones de un motor.
- Las migraciones son responsabilidad del adaptador que las posee, no del host.

## 2. Archivos

- Formato: `NNNN_nombre.up.sql` (obligatorio) y `NNNN_nombre.down.sql` (opcional). `NNNN` es el
  número de versión con ceros a la izquierda, creciente y sin reutilizar; `nombre` en minúsculas con
  guiones o guiones bajos (`0001_init.up.sql`, `0002_add_movement_actor.up.sql`).
- Las migraciones ya publicadas con otra forma (p. ej. `001-rls-force.up.sql` de Inventory) quedan
  como están: una migración publicada es inmutable y no se renombra.
- Cada archivo es SQL plano, sin lógica de aplicación; puede tener varias sentencias. El encabezado
  comenta qué cambia y, si aplica, el procedimiento de recuperación.
- **Inmutabilidad**: una migración publicada no se modifica ni se borra. Una corrección se hace en una
  migración nueva; el checksum (sección 3) detecta la modificación.
- Un cambio de schema nuevo = un número de versión nuevo; nunca se reordena ni se inserta en el
  medio de migraciones ya aplicadas.

## 3. Tabla de versiones y checksum

Cada schema lleva su tabla de versiones:

```sql
create table if not exists <schema>.schema_migrations (
  version text primary key,        -- '0001'
  name text not null,              -- 'init'
  checksum text not null,          -- sha256 hex del .up.sql aplicado
  applied_at timestamptz not null default now(),
  applied_by text not null
);
```

- `checksum` es el SHA-256 en hexadecimal del contenido del archivo `.up.sql` aplicado.
- En cada corrida el runner lee las migraciones del paquete y compara el checksum de cada versión ya
  aplicada con el archivo: si difiere, falla con `MIGRATION_CHECKSUM_MISMATCH` y no aplica nada.
- Una versión registrada en la tabla que no existe en el repo falla con `MIGRATION_MISSING`.
- El registro de la versión se escribe en la misma transacción que la migración.

## 4. Runner

- **Idempotente**: aplica las versiones pendientes en orden; re-ejecutarlo sin cambios no hace nada y
  no reescribe registros.
- **Bloqueo**: toma `pg_advisory_lock(<clave derivada del schema>)` en una conexión dedicada al
  empezar y lo libera al terminar, para que dos ejecuciones simultáneas del mismo schema no se pisen.
  Con el bloqueo tomado, la segunda corrida encuentra todo aplicado y no hace nada.
- **Transaccionalidad**: cada migración corre dentro de una transacción
  (`BEGIN … aplicar … registrar versión … COMMIT`) cuando PostgreSQL lo permite. Las migraciones con
  operaciones no transaccionales (p. ej. `CREATE INDEX CONCURRENTLY`) cumplen la sección 4.1; el test
  de la migración las cubre.
- **Punto de entrada**: el paquete expone un runner (script/CLI) que recibe la conexión/URL y el
  schema; el host lo invoca y los tests usan el mismo. No se incorpora una herramienta externa nueva.
- Si una migración falla, se revierte (o queda el efecto no transaccional documentado) y no se
  registra la versión: la próxima corrida la reintenta.

### 4.1 Migraciones no transaccionales

Un `CREATE INDEX CONCURRENTLY` fallido puede dejar un índice inválido; no alcanza con volver a
ejecutar el archivo. Cualquier migración con sentencias no transaccionales debe:

- **Detectar el estado**: declarar la consulta que verifica si el efecto quedó (p. ej.
  `select indisvalid from pg_index where indexrelid = '...'::regclass`) y una postcondición
  verificable por el runner antes de registrar la versión.
- **Tener un procedimiento de recuperación seguro y verificable** en el encabezado del archivo:
  limpieza de objetos parciales (`DROP INDEX CONCURRENTLY IF EXISTS ...`) o continuación explícita, y
  el orden para re-ejecutarla sin dejar residuos.
- **Ser re-ejecutable desde cualquier estado intermedio**: tras un fallo, aplicar su recuperación y
  volver a correr la migración deja el schema en el estado esperado.
- **No registrarse si el efecto es incierto**: el runner verifica la postcondición antes de escribir
  en `schema_migrations`; si no puede garantirla, falla con `MIGRATION_RECOVERY_REQUIRED` y no marca
  la versión.
- **Tener test de fallo y recuperación**: simular la falla a mitad de la sentencia no transaccional,
  aplicar el procedimiento documentado, re-ejecutar y verificar el schema final.

## 5. Verificación y tests

- **Schema de tests desde cero**: el schema de tests se crea con las mismas migraciones del paquete,
  nunca con un dump ni con SQL paralelo. Un test construye el schema desde cero y verifica que las
  tablas, constraints y políticas esperadas existen.
- **Actualización desde la versión anterior**: seed con datos de prueba, aplicar la migración nueva y
  verificar que los datos y la estructura quedan como se espera.
- **Idempotencia del runner**: correrlo dos veces no cambia nada.
- **Checksum**: modificar un archivo ya aplicado produce `MIGRATION_CHECKSUM_MISMATCH`.
- **Bloqueo**: dos runners simultáneos; uno aplica, el otro espera y no duplica.
- **`down.sql` cuando existe**: aplicar `up`, aplicar `down`, aplicar `up` de nuevo vuelve al estado
  esperado.
- **No transaccional**: fallo a mitad y recuperación documentada; el runner no registra la versión
  hasta que la postcondición se cumple.

## 6. Prohibiciones

- `DROP SCHEMA` (incluido `DROP SCHEMA ... CASCADE`) en el camino productivo. La baja de datos es una
  migración explícita y versionada con su procedimiento documentado.
- Modificar o borrar una migración ya publicada.
- Crear tablas de negocio fuera de las migraciones (tests, host o scripts ad hoc).
- Usar las migraciones como seed de datos de negocio: los datos iniciales de una empresa son pasos
  idempotentes de `Provisioning` (`docs/saas-contracts.md`).

## 7. `down.sql`

- Es opcional. Cuando existe, revierte exactamente lo que hace el `up` y se prueba (`up → down → up`).
- Las migraciones destructivas (pérdida de datos, cambios de tipo irreversibles) van solo hacia
  adelante (`up` sin `down`) y documentan en el encabezado el procedimiento de recuperación (backup y
  restore o migración compensatoria).
- En producción se prioriza forward + recuperación: el `down` es para desarrollo y tests cuando es
  seguro.

## 8. Fuera de alcance

- No define el deploy ni la orquestación de despliegue: es del host.
- No define seeds de negocio ni el catálogo de planes.
- No introduce una herramienta de migraciones nueva ni código ejecutable en esta tarea.
