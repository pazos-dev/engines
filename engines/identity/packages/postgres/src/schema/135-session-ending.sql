-- 135 · Como termina una sesion (S7, D33, L33).
--
-- `revoked_at` decia dos cosas a la vez: "alguien la revoco" y "vencio y el barrido la cerro". Son hechos
-- distintos —en el primero una persona decidio terminarla, en el segundo se termino sola— y una fila que
-- no los distingue no se puede auditar despues. `closed_at` es el segundo: lo escribe
-- `SessionRepository.closeExpiredByUser` con el instante en que de verdad murio la sesion, el primero de
-- sus dos plazos, nunca el `now()` del barrido.
--
-- El agregado `Session` no cambia (L33): cerrar es un acto de persistencia, no un estado del dominio. Una
-- sesion cerrada esta vencida, y `Session.isActiveAt` ya la rechaza por fecha; `Session.revoke` sigue
-- negandose a revocar una vencida, porque revocar es decidir y cerrar es anotar lo que paso.
--
-- El unico parcial de S7 pasa a mirar las dos columnas: el lugar de "una sola sesion viva" se libera
-- cuando la fila fue revocada **o** cerrada. Una sesion vencida y sin revocar sigue ocupandolo hasta que
-- el barrido la cierre, que es lo que impide que un usuario quede trabado para siempre (L32).
--
-- Este archivo sigue a `130-session.sql` porque agrega a esa tabla; el esquema se aplica en orden y el
-- resultado de los dos archivos es la definicion vigente de `session`.

alter table session add column closed_at timestamptz;

-- Una fila termina de una sola forma. Las dos columnas escritas a la vez no se pueden leer: no se sabria
-- si la revocaron o si se cerro, que es exactamente la ambiguedad que este archivo deshace.
alter table session add constraint session_ending_ck
  check (revoked_at is null or closed_at is null);

-- El predicado viejo solo miraba `revoked_at`, asi que una fila cerrada por vencimiento habria seguido
-- ocupando el lugar. Se rehace el unico con las dos columnas.
drop index session_single_live_uk;

create unique index session_single_live_uk on session (user_id)
  where revoked_at is null and closed_at is null;
