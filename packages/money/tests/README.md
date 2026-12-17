# Pruebas del kernel

Archivos `*.test.mjs` con `node:test` y `node:assert/strict`; importan la superficie pública del
paquete desde `../dist/index.js`, nunca un archivo interno. Ejecutar `pnpm build` antes de
`pnpm test` para verificar el código recién compilado.

| Ruta | Contenido |
| --- | --- |
| `tests/public-api.test.mjs` | Superficie pública del barril y de las declaraciones de tipos que emite el build. |
| `tests/<concepto>.test.mjs` | Reglas del concepto (`currency`, `decimal`, `money`, `rounding`, `exchange-rate`). |
| `tests/runtime-constructors.test.mjs` | Los constructores privados rechazan `new` directo desde JavaScript. |
| `tests/catalog-regeneration.test.mjs` | Regenera el catálogo offline desde `tests/fixtures/iso4217-list-one.xml` y lo compara byte a byte con el versionado. |

`scripts/run-tests.mjs` descubre `*.test.mjs` de forma recursiva, así que agregar una carpeta no
requiere tocar el runner. El runner termina con código 1 si no encuentra pruebas; no añadir pruebas
vacías ni convertir criterios documentados en `todo` para simular cobertura.
