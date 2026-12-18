# Outbox e inbox durables

Contrato transversal para comunicar motores sin broker: el productor escribe el hecho y su mensaje
en la misma transacción (outbox), el coordinador persistente del host lo entrega al menos una vez y
cada consumidor lo procesa de forma idempotente (inbox). Decisión D4 de `odd/tasks/erp-modular.md`.
Ver también `docs/multiempresa.md`, `docs/idempotencia.md` y `docs/migraciones.md`.

## 1. Principios

- **Entrega al menos una vez, sin broker**: PostgreSQL es la cola. No se incorpora Kafka, RabbitMQ ni
  Redis en esta fase.
- **Outbox en el schema del productor**: la primera implementación vive en el schema de Billing (D4);
  se extrae a kernel cuando un segundo motor lo necesite. El productor es dueño de su tabla de outbox
  y sus migraciones (`docs/migraciones.md`).
- **Atómico con el hecho**: la fila de outbox se escribe en la misma transacción que el hecho de
  negocio; o quedan las dos, o no queda ninguna.
- **El productor no espera al consumidor**: después del commit sigue su camino. Tampoco conoce a sus
  consumidores: el enrutamiento `topic → consumidores` es del host (sección 2.2).
- **Nunca se borra la fila de outbox antes de `done`**: las filas terminadas se conservan según la
  retención que fije el productor; borrarlas no es requisito de la entrega.
- **No hay orden global garantizado** entre mensajes ni entre consumidores. El orden que importa es el
  de los hechos dentro de la misma transacción del productor.

## 2. Modelo de datos del productor

```sql
create table outbox_message (
  producer text not null,          -- motor productor, p. ej. 'billing'
  id text not null,                -- id del mensaje, único dentro del productor
  company_id text not null,
  topic text not null,
  aggregate_id text not null,
  payload jsonb not null,          -- incluye "payloadVersion" obligatorio
  idempotency_key text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, id),
  unique (company_id, topic, idempotency_key)
);

create table outbox_delivery (
  company_id text not null,
  producer text not null,
  message_id text not null,
  consumer text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  claim_id uuid,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, producer, message_id, consumer),
  foreign key (company_id, producer, message_id)
    references outbox_message (company_id, producer, id)
);
```

- **Identidad del mensaje**: `(producer, message_id)`; el productor genera el id. El sobre que recibe
  el consumidor lleva `producer`, `messageId`, `topic`, `companyId`, `aggregateId`, `payloadVersion` y
  `payload`.
- **`payload`** es un objeto JSON con `payloadVersion` (entero) obligatorio y validado al escribir; la
  versión desconocida por un consumidor es un error permanente (la entrega pasa a `failed`, no se
  reintenta en vano).
- **`idempotency_key` identifica el hecho, no el documento**: dos hechos distintos sobre el mismo
  documento son claves distintas (p. ej. `invoice:<id>:issued`, `invoice:<id>:delivered`,
  `invoice:<id>:voided`). El único es `(company_id, topic, idempotency_key)`: emitir y entregar no
  colisionan.
- **Los campos de reclamación y lease viven solo en `outbox_delivery`** (`claim_id`, `locked_by`,
  `locked_until`, `attempts`, `available_at`, `last_error`). La fila padre no los duplica.
- Ambas tablas llevan `company_id`, RLS y FK compuesta (`docs/multiempresa.md`).

### 2.1 Estado del mensaje padre

El `status` de `outbox_message` es un resumen derivado de sus entregas: `done` cuando todas están
`done`; `failed` cuando todas terminaron (`done` o `failed`) y al menos una está `failed`;
`processing` cuando alguna está en `processing` o ya existen entregas y no todas terminaron; `pending`
mientras el mensaje no tiene entregas.

Cada vez que una entrega cambia de estado, la misma transacción bloquea la fila padre
(`SELECT ... FROM outbox_message WHERE company_id = $c AND producer = $p AND id = $m FOR UPDATE`) y
recalcula el resumen desde `outbox_delivery`. Así, cuando dos consumidores completan a la vez, las
finalizaciones se serializan sobre la fila padre y el resumen no se pisa ni queda desactualizado.

### 2.2 Enrutamiento del host

- El productor declara solo `topic` y `payload`; **no sabe quién consume**.
- El host es dueño de la tabla de enrutamiento `topic → consumidores` y la aplica el coordinador: al
  reclamar un mensaje `pending` que todavía no tiene entregas, el coordinador bloquea la fila del
  mensaje (`FOR UPDATE SKIP LOCKED`), lee el enrutamiento vigente e inserta una fila de
  `outbox_delivery` por consumidor en la misma transacción. Solo un worker reparte un mensaje
  (la fila padre bloqueada lo garantiza); los consumidores se crean una vez.
- Un cambio de enrutamiento rige para los mensajes que todavía no se repartieron; un mensaje con
  entregas conserva su conjunto de consumidores. Agregar un consumidor a un topic con historia exige
  backfill o un topic nuevo.

## 3. El coordinador persistente del host

Es un servicio del host que reparte y reclama entregas y las despacha a los consumidores; puede correr
en uno o varios procesos y workers.

### 3.1 Reclamo con lease

Cada reclamación toma una entrega con `FOR UPDATE SKIP LOCKED`, le asigna un `claim_id` (uuid) nuevo,
un `locked_until = now() + lease` y suma un intento:

```sql
update outbox_delivery
set status = 'processing',
    claim_id = gen_random_uuid(),
    locked_by = $worker,
    locked_until = now() + $lease,
    attempts = attempts + 1,
    updated_at = now()
where (company_id, producer, message_id, consumer) in (
  select company_id, producer, message_id, consumer
  from outbox_delivery
  where available_at <= now()
    and (status = 'pending' or (status = 'processing' and locked_until <= now()))
  order by available_at
  limit $n
  for update skip locked
)
returning company_id, producer, message_id, consumer, claim_id;
```

- **Lease renovable**: mientras trabaja, el worker renueva el lease
  (`set locked_until = now() + $lease where ... and claim_id = $claim and status = 'processing'`). Si
  la renovación no afecta filas, perdió la reclamación y no continúa aplicando efectos nuevos.
- **Actualizaciones condicionadas**: todo pase a `done`, `failed` o `pending` se hace con
  `where claim_id = $claim and status = 'processing'`. Un worker cuyo lease venció y otro worker
  reclamó no puede marcar nada.
- **Proceso muerto = intento consumido**: `attempts` se incrementa al reclamar, no al fallar. Si un
  worker muere y el lease vence, la entrega vuelve a ser reclamable por otro worker con un `claim_id`
  distinto y suma un intento. El máximo de intentos configurables cuenta también estas reclamaciones:
  una entrega que tira abajo a cada worker agota el máximo y pasa a `failed`, sin reintentos
  infinitos.
- **Reintentos**: al fallar, la entrega vuelve a `pending` con `available_at = now() + backoff` y
  backoff exponencial (base y tope configurables), `last_error` con el motivo. Agotado el máximo de
  intentos, pasa a `failed`. El requeue es manual y explícito (`failed → pending` con
  `available_at = now()` y `attempts = 0`), por entrega o por mensaje (reabre las entregas `failed`);
  nunca se resetea solo.
- No se re-reclama una entrega `done`.

### 3.2 Coordinador y RLS

El coordinador necesita leer filas de todas las empresas, y no por eso el rol de la aplicación gana
privilegios:

- El coordinador conecta con un rol dedicado `erp_outbox_coordinator`, con grants de `SELECT`,
  `INSERT` y `UPDATE` solo sobre las tablas de outbox (`outbox_message`, `outbox_delivery`) y una
  política RLS permisiva dirigida a ese rol:

  ```sql
  create policy outbox_coordinator on outbox_delivery
    for all to erp_outbox_coordinator
    using (true) with check (true);
  ```

  El rol no es owner ni tiene `BYPASSRLS`. Las políticas de la aplicación siguen vigentes para el rol
  de la aplicación.
- El coordinador lee `company_id` de la entrega, arma el `CompanyScope` de esa fila y se lo entrega al
  adaptador del consumidor, que abre su propia unidad de trabajo y fija el ámbito en la transacción
  (`SET LOCAL app.company_id` o `set_config('app.company_id', $1, true)`, `docs/multiempresa.md`). Un
  consumidor nunca procesa una fila de otra empresa ni recibe el ámbito ambiente del coordinador.
- El coordinador no tiene acceso al resto de los schemas de negocio.

## 4. Consumidor e inbox

Cada consumidor declara su tabla de inbox en su propio schema, con migración versionada:

```sql
create table inbox_message (
  company_id text not null,
  producer text not null,
  consumer text not null,
  message_id text not null,
  received_at timestamptz not null default now(),
  primary key (company_id, producer, consumer, message_id)
);
```

- **Procesamiento**: en una unidad de trabajo del adaptador consumidor con su `CompanyScope`, se
  inserta en el inbox con `INSERT ... ON CONFLICT (company_id, producer, consumer, message_id) DO
  NOTHING`. Si no se insertó fila, el mensaje ya estaba procesado: no se re-ejecuta el efecto y la
  entrega se marca `done`. Si se insertó, se aplica el efecto en la misma transacción y se confirma.
  Si la transacción falla, no queda ni efecto ni fila de inbox: el reintento es válido.
- La clave del inbox incluye `producer`: los identificadores de mensaje son únicos dentro de cada
  productor y dos motores distintos pueden usar el mismo id sin colisionar.
- **Idempotencia de negocio**: cuando el efecto tiene su propia clave (p. ej. el asiento con clave =
  documento, D10), el consumidor además usa `docs/idempotencia.md`. El inbox evita repetir el
  procesamiento; la clave de negocio evita repetir el efecto aguas abajo.
- El consumidor no llama al productor ni a otro motor: solo lee el mensaje y escribe en su schema.
- El consumidor no lee la tabla de outbox del productor; recibe el sobre ya firmado por el contrato
  del topic.

## 5. Multi-consumidor y fallos parciales

- Cada hecho genera una entrega por consumidor enrutado por el host. Si Contabilidad procesa bien e
  Inventory falla, la entrega de Contabilidad queda `done` (no se re-ejecuta) y la de Inventory
  reintenta con su backoff; la fila de outbox queda `processing` hasta que todas terminen.
- Un consumidor en `failed` no bloquea a los demás: cada entrega avanza por separado y la fila de
  outbox se cierra cuando todas terminaron (estado `failed` si alguna quedó `failed`).
- Un topic con un solo consumidor sigue el mismo modelo (una entrega por mensaje).

## 6. Consistencia entre motores

El outbox garantiza persistencia y entrega al menos una vez; **no** da atomicidad entre motores ni una
transacción distribuida. Cuando un flujo cruza motores (venta emitida y consumo de inventario que
falla definitivamente), la política de reintento, compensación o cancelación es una regla de negocio:
la define el flujo en su documento de motor (Billing la declara en T5.4) y la ejecuta el coordinador de
procesos del host, que observa los estados de entrega y dispara los comandos de compensación. Los
consumidores no inventan compensaciones por su cuenta.

## 7. Tests obligatorios

Cada adaptador con outbox/inbox prueba, contra PostgreSQL real y con los roles reales:

1. **Atomicidad**: si la transacción del hecho falla no hay fila de outbox ni entregas; si commitea,
   hay mensaje y, tras el reparto del coordinador, una entrega por consumidor enrutado.
2. **Reclamo concurrente**: dos workers sobre la misma entrega; `SKIP LOCKED` deja que solo uno la
   reclame y no hay doble procesamiento; el reparto de un mensaje `pending` crea las entregas una
   sola vez.
3. **Lease vencido cuenta intento**: un worker muerto (lease vencido) es reclamado por otro con
   `claim_id` distinto y `attempts` incrementado; repetido hasta el máximo, la entrega termina en
   `failed`; el original no puede marcar `done` (su update condicionado no afecta filas).
4. **Renovación y condición**: un update con `claim_id` viejo no cambia estado; la renovación extiende
   `locked_until` mientras el worker trabaja.
5. **Reintento y tope**: backoff creciente, `failed` tras el máximo (también por muertes de worker),
   requeue manual como único camino de recuperación.
6. **Inbox**: replay de la misma entrega no duplica el efecto; dos productores distintos con el mismo
   `message_id` no colisionan en el inbox.
7. **Multi-consumidor y padre**: éxito de un consumidor y fallo de otro dejan estados independientes;
   la fila outbox pasa a `done` solo cuando todas las entregas están `done`; dos consumidores que
   completan a la vez dejan el resumen del padre correcto.
8. **Hechos distintos del mismo documento**: emitir y entregar el mismo documento generan dos
   mensajes con claves idempotentes distintas (no chocan en `(company_id, topic, idempotency_key)`).
9. **RLS**: el rol de la aplicación no ve outbox de otra empresa; `erp_outbox_coordinator` sí y no
   tiene `BYPASSRLS`; el consumidor procesa solo la empresa de la fila.
10. **Enrutamiento del host**: el productor no conoce consumidores; un consumidor agregado al
    enrutamiento no altera mensajes ya repartidos.

## 8. Fuera de alcance

- Broker externo, stream o scheduler.
- Orden global entre mensajes.
- La implementación del outbox en Billing (T5.8) y su extracción a kernel (cuando exista un segundo
  motor que lo use, D4).
