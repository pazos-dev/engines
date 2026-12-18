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
- **Atómico con el hecho**: la fila de outbox y sus entregas se escriben en la misma transacción que
  el hecho de negocio; o quedan los dos, o no queda ninguno.
- **El productor no espera al consumidor**: después del commit sigue su camino.
- **Nunca se borra la fila de outbox antes de `done`**: las filas terminadas se conservan según la
  retención que fije el productor; borrarlas no es requisito de la entrega.
- **No hay orden global garantizado** entre mensajes ni entre consumidores. El orden que importa es el
  de los hechos dentro de la misma transacción del productor.

## 2. Modelo de datos del productor

```sql
create table outbox_message (
  id text not null,
  company_id text not null,
  topic text not null,
  aggregate_id text not null,
  payload jsonb not null,          -- incluye "payloadVersion" obligatorio
  idempotency_key text not null,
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
  primary key (company_id, id),
  unique (company_id, idempotency_key)
);

create table outbox_delivery (
  company_id text not null,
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
  primary key (company_id, message_id, consumer),
  foreign key (company_id, message_id) references outbox_message (company_id, id)
);
```

- `payload` es un objeto JSON con `payloadVersion` (entero) obligatorio y validado al escribir; la
  versión desconocida por un consumidor es un error permanente (la entrega pasa a `failed`, no se
  reintenta en vano).
- `idempotency_key` identifica el hecho en el productor (p. ej. el id del documento); el índice único
  por `(company_id, idempotency_key)` evita encolar dos veces el mismo hecho.
- Ambas tablas llevan `company_id`, RLS y FK compuesta (`docs/multiempresa.md`).
- Los consumidores de cada `topic` se declaran en el paquete del productor. Al escribir el mensaje se
  crean en la misma transacción todas las filas de `outbox_delivery` de los consumidores declarados.
  Agregar un consumidor a un topic que ya tiene historia exige backfill propio o un topic nuevo.
- **Estado de la fila de outbox**: es un resumen derivado de sus entregas. `done` solo cuando todas
  las entregas están `done`; `failed` cuando todas terminaron (`done` o `failed`) y al menos una está
  `failed`; `processing` cuando alguna está `processing`; `pending` en el resto.

## 3. El coordinador persistente del host

Es un servicio del host que reclama entregas y las despacha a los consumidores; puede correr en uno o
varios procesos y workers.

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
where (company_id, message_id, consumer) in (
  select company_id, message_id, consumer
  from outbox_delivery
  where available_at <= now()
    and (status = 'pending' or (status = 'processing' and locked_until <= now()))
  order by available_at
  limit $n
  for update skip locked
)
returning company_id, message_id, consumer, claim_id;
```

- **Lease renovable**: mientras trabaja, el worker renueva el lease
  (`set locked_until = now() + $lease where ... and claim_id = $claim and status = 'processing'`). Si
  la renovación no afecta filas, perdió la reclamación y no continúa aplicando efectos nuevos.
- **Actualizaciones condicionadas**: todo pase a `done`, `failed` o `pending` se hace con
  `where claim_id = $claim and status = 'processing'`. Un worker cuyo lease venció y otro worker
  reclamó no puede marcar nada.
- **Proceso muerto**: si el worker muere, el lease vence (`locked_until <= now()`) y la entrega vuelve
  a ser reclamable por otro worker con un `claim_id` distinto.
- **Reintentos**: al fallar, la entrega vuelve a `pending` con `available_at = now() + backoff` y
  backoff exponencial (base y tope configurables), `last_error` con el motivo. Agotado el máximo de
  intentos configurable, pasa a `failed`. El requeue es manual y explícito (`failed → pending` con
  `available_at = now()` y `attempts = 0`), por entrega o por mensaje (reabre las entregas `failed`);
  nunca se resetea solo.
- No se re-reclama una entrega `done`.

### 3.2 Coordinador y RLS

El coordinador necesita leer filas de todas las empresas, y no por eso el rol de la aplicación gana
privilegios:

- El coordinador conecta con un rol dedicado `erp_outbox_coordinator`, con grants de `SELECT` y
  `UPDATE` solo sobre las tablas de outbox (`outbox_message`, `outbox_delivery`) y una política RLS
  permisiva dirigida a ese rol:

  ```sql
  create policy outbox_coordinator on outbox_delivery
    for all to erp_outbox_coordinator
    using (true) with check (true);
  ```

  El rol no es owner ni tiene `BYPASSRLS`. Las políticas de la aplicación siguen vigentes para el rol
  de la aplicación.
- El coordinador lee `company_id` de la entrega, arma el `CompanyScope` de esa fila y se lo entrega al
  adaptador del consumidor, que abre su propia unidad de trabajo con `set_config('app.current_company',
  $1, true)` (`docs/multiempresa.md`). Un consumidor nunca procesa una fila de otra empresa ni recibe
  el ámbito ambiente del coordinador.
- El coordinador no tiene acceso al resto de los schemas de negocio.

## 4. Consumidor e inbox

Cada consumidor declara su tabla de inbox en su propio schema, con migración versionada:

```sql
create table inbox_message (
  company_id text not null,
  consumer text not null,
  message_id text not null,
  received_at timestamptz not null default now(),
  primary key (company_id, consumer, message_id)
);
```

- **Procesamiento**: en una unidad de trabajo del adaptador consumidor con su `CompanyScope`, se
  inserta en el inbox con `INSERT ... ON CONFLICT (company_id, consumer, message_id) DO NOTHING`.
  Si no se insertó fila, el mensaje ya estaba procesado: no se re-ejecuta el efecto y la entrega se
  marca `done`. Si se insertó, se aplica el efecto en la misma transacción y se confirma. Si la
  transacción falla, no queda ni efecto ni fila de inbox: el reintento es válido.
- **Idempotencia de negocio**: cuando el efecto tiene su propia clave (p. ej. el asiento con clave =
  documento, D10), el consumidor además usa `docs/idempotencia.md`. El inbox evita repetir el
  procesamiento; la clave de negocio evita repetir el efecto aguas abajo.
- El consumidor no llama al productor ni a otro motor: solo lee el mensaje y escribe en su schema.
- El consumidor no lee la tabla de outbox del productor; recibe el mensaje ya firmado por el contrato
  del topic (payload + `companyId` + `messageId`).

## 5. Multi-consumidor y fallos parciales

- Cada hecho genera una entrega por consumidor declarado. Si Contabilidad procesa bien y Inventory
  falla, la entrega de Contabilidad queda `done` (no se re-ejecuta) y la de Inventory reintenta con su
  backoff; la fila de outbox queda `processing` hasta que todas terminen.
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
   hay mensaje y una entrega por consumidor.
2. **Reclamo concurrente**: dos workers sobre la misma entrega; `SKIP LOCKED` deja que solo uno la
   reclame y no hay doble procesamiento.
3. **Lease vencido**: un worker muerto (lease vencido) es reclamado por otro con `claim_id` distinto;
   el original no puede marcar `done` (su update condicionado no afecta filas).
4. **Renovación y condición**: un update con `claim_id` viejo no cambia estado; la renovación extiende
   `locked_until` mientras el worker trabaja.
5. **Reintento y tope**: backoff creciente, `failed` tras el máximo, requeue manual como único camino
   de recuperación.
6. **Inbox**: replay de la misma entrega no duplica el efecto.
7. **Multi-consumidor**: éxito de un consumidor y fallo de otro dejan estados independientes; la fila
   outbox pasa a `done` solo cuando todas las entregas están `done`.
8. **RLS**: el rol de la aplicación no ve outbox de otra empresa; `erp_outbox_coordinator` sí y no
   tiene `BYPASSRLS`; el consumidor procesa solo la empresa de la fila.

## 8. Fuera de alcance

- Broker externo, stream o scheduler.
- Orden global entre mensajes.
- La implementación del outbox en Billing (T5.8) y su extracción a kernel (cuando exista un segundo
  motor que lo use, D4).
