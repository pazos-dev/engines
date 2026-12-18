# Idempotencia — claves idempotentes

Contrato transversal para que una operación que muta estado no repita su efecto ante reintentos o
solicitudes concurrentes con la misma clave. Es un contrato reutilizable: cada adaptador implementa la
misma forma de tabla, el mismo protocolo y los mismos errores, sin compartir una librería común.
Ver también `docs/multiempresa.md` y `docs/outbox-inbox.md`.

## 1. Cuándo es obligatoria

- **Operaciones obligatorias**: emitir comprobante (Billing), postear asiento (Contabilidad), consumir
  reserva o registrar movimiento (Inventory) y crear garantía desde outbox (Warranty).
- Cualquier operación que mute estado y pueda reintentarse (reintento del usuario, del cliente o del
  coordinador de outbox) lleva clave idempotente.
- La clave la provee el llamador. El coordinador de outbox usa como clave el `idempotency_key` del
  mensaje (o el `message_id`), de modo que el replay de una entrega no repite el efecto.

## 2. Modelo de datos

Cada adaptador declara la tabla en su schema, con migración versionada (`docs/migraciones.md`), y con
`company_id` + RLS (`docs/multiempresa.md`):

```sql
create table idempotency_key (
  company_id text not null,
  scope text not null,              -- ámbito de la clave: ver abajo
  operation text not null,
  key text not null,
  request_fingerprint text not null, -- sha256 hex del request canónico
  status text not null
    check (status in ('in_progress', 'completed')),
  operation_id uuid not null,        -- id permanente del efecto externo; igual en todos los reintentos
  claim_id uuid,                     -- id temporal del worker que reclama; cambia al recuperar
  claimed_at timestamptz,
  result_ref text,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null,
  primary key (company_id, scope, operation, key)
);
```

- **`scope`**: identidad inequívoca del ámbito de la operación. Normalmente es la empresa
  (`companyId`). Cuando la unicidad real del recurso es más fina, el ámbito incluye todos los
  identificadores que correspondan: por ejemplo, en Contabilidad `scope = '<companyId>:<ledgerId>'` si
  el ledger es único dentro de la empresa. Se usan identificadores opacos, nunca nombres visibles.
- **`operation`**: el nombre estable de la operación (`issue-document`, `post-entry`,
  `consume-reservation`, `grant-warranty`); no cambia entre versiones de la API.
- **`key`**: la clave del llamador, tratada como cadena opaca (sin normalizar).

## 3. Fingerprint canónico

- El fingerprint se calcula sobre las entradas de negocio que determinan el efecto (no sobre metadatos
  de transporte, timestamps ni el actor).
- **Serialización canónica**: objeto JSON con las claves ordenadas lexicográficamente por code point,
  sin espacios, strings en UTF-8, arrays en su orden, números en forma decimal exacta sin ceros a la
  izquierda ni `-0` (los montos van como enteros/strings según su DTO, nunca como `number` flotante).
  Se documenta el canonicalizador en el adaptador y se prueba que dos serializaciones equivalentes den
  el mismo texto.
- El hash es **SHA-256 en hexadecimal** (minúsculas) del texto canónico. El fingerprint se guarda
  como texto para poder compararlo; nunca se compara el payload crudo.

## 4. Protocolo de ejecución (concurrencia)

No se usa `if (!exists(key)) execute()`. La clave se reclama dentro de la misma transacción del
efecto, con la restricción única como árbitro:

1. Dentro de la transacción del efecto:
   `INSERT INTO idempotency_key (...) VALUES (...) ON CONFLICT (company_id, scope, operation, key) DO
   NOTHING;`
2. Si insertó una fila, el llamador es el dueño de la clave: ejecuta el efecto, guarda
   `result_ref`/`result`, marca `status = 'completed'`, `completed_at` y `expires_at`, y hace commit.
3. Si no insertó ninguna fila, la clave ya existe:
   - `status = 'completed'` y mismo `request_fingerprint`: se devuelve el resultado guardado sin
     re-ejecutar nada;
   - `request_fingerprint` distinto: falla con `IDEMPOTENCY_KEY_CONFLICT`;
   - `status = 'in_progress'` (solo operaciones en dos fases): mismo fingerprint devuelve
     `IDEMPOTENCY_IN_PROGRESS`; distinto fingerprint devuelve `IDEMPOTENCY_KEY_CONFLICT`.
4. Si la transacción hace rollback, no queda fila de clave: el reintento vuelve a empezar y ejecuta.

Detalle de concurrencia: si la transacción del primero todavía no commiteó, el `INSERT` del segundo
espera sobre el índice único hasta que el primero termine. Con commit del primero, el segundo ve la
fila y resuelve por fingerprint; con rollback del primero, el segundo inserta y ejecuta. Nunca hay dos
efectos para la misma clave.

### 4.1 Operaciones en dos fases (efectos externos)

Cuando el efecto depende de un sistema externo que no participa de la transacción (por ejemplo el
puerto fiscal, D11), la clave tiene dos identificadores que no se confunden:

- **`operation_id`**: identificador permanente de la operación externa. Se genera una sola vez, al
  reclamar la clave por primera vez, y sobrevive a todos los reintentos y recuperaciones: es la
  referencia que se manda al sistema externo para que reconozca la misma operación.
- **`claim_id`**: identificador temporal del worker que reclama en ese momento. Cambia en cada
  reclamación (cuando otro worker retoma el trabajo vencido); no se manda como referencia de la
  operación externa.

Protocolo:

1. Fase 1: se commitea la reclamación con `status = 'in_progress'`, `operation_id`, `claim_id` y
   `claimed_at`. Si la clave ya existía en `in_progress` vencida, el reintento toma la reclamación con
   un `claim_id` nuevo y conserva el `operation_id` original.
2. Se invoca al sistema externo con `operation_id` como clave de idempotencia de la operación.
3. **Resultado externo desconocido** (timeout, caída del worker después del efecto externo): primero
   se reconcilia con el sistema externo consultando por `operation_id`; nunca se re-ejecuta a ciegas.
   Si el sistema externo ya registró la operación, se guarda su resultado y se completa; si confirma
   que no la registró, se reintenta la ejecución con el mismo `operation_id`; si no permite
   reconciliar, la clave queda `in_progress` y el llamador recibe `IDEMPOTENCY_IN_PROGRESS`
   (reintentable). Es la regla de reconciliación de D11.
4. Fase 2: en la transacción del efecto se pasa a `completed` con
   `where ... and claim_id = $claim and status = 'in_progress'`. Si no afecta filas, la reclamación se
   perdió y no se sobrescribe el resultado.
5. Una clave `in_progress` más vieja que el timeout (`claimed_at` vencido) puede ser reclamada por un
   reintento con un `claim_id` nuevo (mismo `operation_id`); si el llamador no reclama, recibe
   `IDEMPOTENCY_IN_PROGRESS`.

Los errores operativos (validación, stock insuficiente, permiso) hacen rollback y no dejan clave: la
misma clave puede reintentarse después de corregir la causa. La colisión de clave
(`IDEMPOTENCY_KEY_CONFLICT`) es un error distinto, no reintentable con la misma clave: el llamador
debe generar una clave nueva o corregir el request.

## 5. Resultado guardado y replay

- Se guarda `result_ref` (id opaco del recurso producido) y/o `result` (el DTO JSON de la respuesta).
  El replay devuelve exactamente el mismo resultado guardado, sin recalcular ni re-ejecutar efectos.
- La autorización se verifica antes de atender la clave (Identity/host): el replay solo devuelve el
  resultado dentro del mismo ámbito ya autorizado.
- La operación que reintenta con la misma clave y mismo fingerprint no ejecuta efectos ni auditoría
  duplicada que dependa de la ejecución.

## 6. Conservación

- `expires_at = created_at + retención`, con retención configurable por adaptador (por defecto 30
  días).
- La limpieza periódica borra solo filas `completed` con `expires_at <= now()`; nunca borra
  `in_progress`. Una clave vencida se puede re-ejecutar (registro nuevo).
- La limpieza es un trabajo del adaptador o del host con su propio ámbito; no corre en el camino de
  la operación.

## 7. Contrato reutilizable

Cada adaptador `*-postgres` implementa la misma forma de tabla, el mismo protocolo de reclamación, los
mismos nombres de error y la misma canonicalización. No hace falta compartir una librería: la
implementación es por adaptador, y se extrae a kernel cuando exista un segundo consumidor real (la
misma regla que el outbox, D4).

## 8. Tests obligatorios

Contra PostgreSQL real y con el rol real de la aplicación:

1. **Concurrencia real**: dos conexiones con la misma clave y mismo fingerprint; se ejecuta un solo
   efecto y ambas reciben el mismo resultado.
2. **Conflicto**: misma clave con fingerprint distinto falla con `IDEMPOTENCY_KEY_CONFLICT` y no deja
   efecto ni cambia el resultado guardado.
3. **Rollback libera**: un primer intento que falla por error operativo no deja clave; el reintento
   con la misma clave ejecuta.
4. **Replay**: la segunda llamada no re-ejecuta efectos (se cuentan las escrituras) y devuelve el
   mismo resultado.
5. **Dos fases**: un `in_progress` concurrente devuelve `IDEMPOTENCY_IN_PROGRESS`; un claim vencido es
   reclamable conservando el mismo `operation_id` (`claim-001` y `claim-002` comparten
   `operation_id`); el claim viejo no completa; un resultado externo desconocido se reconcilia por
   `operation_id` antes de reintentar y no produce una segunda emisión.
6. **Canonicalización**: dos serializaciones equivalentes dan el mismo hash; cambiar un campo
   significativo da otro hash.
7. **Retención**: una clave `completed` vencida se puede re-ejecutar; la limpieza no borra
   `in_progress`.
8. **RLS**: claves de otra empresa invisibles; el ámbito incluye la empresa.

## 9. Fuera de alcance

- No define la clave de negocio de cada operación (eso es de cada motor; por ejemplo, en Contabilidad
  la clave del asiento es el documento, D10).
- No define reintentos de red del cliente ni backoff: es de cada llamador.
- No implementa código en esta tarea.
