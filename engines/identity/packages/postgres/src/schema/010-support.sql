-- 010 · Lo que comparten las trece tablas.
--
-- Dos objetos y nada mas: el dominio de las configuraciones (S11, S12, D14, D42) y el trigger que
-- mueve `updated_at`. Los dos van primero porque cada tabla los referencia.

-- Un `jsonb` abierto es dato persistido sin validar (D14). El dominio cierra la forma que el
-- adaptador puede guardar: objeto, `schemaVersion` entero positivo y el tope de 4 KB del value
-- object. Las claves conocidas y los rangos de cada campo son del core, que valida el value object
-- antes de escribir; aca se rechaza lo que no se puede migrar despues (D42).
create domain identity_settings as jsonb
  constraint identity_settings_shape_ck check (
    value is null
    or (
      jsonb_typeof(value) = 'object'
      and value ? 'schemaVersion'
      and jsonb_typeof(value -> 'schemaVersion') = 'number'
      and coalesce((value ->> 'schemaVersion') ~ '^[1-9][0-9]{0,8}$', false)
      and octet_length(value::text) <= 4096
    )
  );

-- Un `updated_at` que no se mueve es una auditoria que miente. La columna la escribe el adaptador,
-- pero la garantia la da la base: `now()` es el reloj de la transaccion, no el del host.
create function identity_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
