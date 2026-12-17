# UI local de servicios

Playground local para probar el motor de catálogo/servicios contra un backend en memoria o
PostgreSQL, sin dependencias nuevas: servidor `node:http` y archivos estáticos propios.

## Cómo correr

```bash
cd engines/catalog
pnpm build
pnpm ui
# o directamente:
node ui/server.mjs --port 4173 --target memory
node ui/server.mjs --port 4195 --target memory --company alfa
```

Flags:

- `--port <n>`: puerto local en `127.0.0.1` (por defecto `4173`).
- `--target memory|postgres`: backend inicial (por defecto `memory`).
- `--company <texto>`: compañía del catálogo (por defecto `empresa-demo`); no puede venir vacía.
- `--help`: ayuda.

La compañía es el alcance de la instancia del motor, no un parámetro de cada pedido: se entrega al
construir los repositorios en memoria o al abrir el catálogo Postgres, y reiniciar datos o cambiar de
backend conserva la misma compañía. Memoria y Postgres quedan aislados a esa compañía, que se muestra
en el encabezado de la UI y viaja en `GET /api/state`.

La UI importa el paquete compilado desde `dist/`, así que `pnpm build` tiene que estar hecho
antes; si falta, el servidor sale con un mensaje indicándolo.

Postgres usa `CATALOG_PG_URL` o, si no está definida,
`postgresql://postgres:postgres@127.0.0.1:5432/postgres`. Cada vez que se elige (o reinicia) el
backend Postgres se crea un catálogo de prueba nuevo `catalog_test_ui_<sufijo>` con
`createSchema()`, que borra y recrea sus cinco esquemas y queda acotado a la compañía activa: no lo
apuntes a una base con datos reales.

## Base sembrada

Al arrancar, y después de cada `Reiniciar datos` o cambio de backend, se siembra el catálogo base
con `seedBaseCatalog` del `bench` (el mismo generador de datos coherentes):

- atributos `a-marca` (Marca) y `a-modelo` (Modelo);
- categorías: `cat-dispositivos` con `cat-celulares`, `cat-tablets` y `cat-notebooks`, y
  `cat-repuestos` con `cat-rep-pantallas`, `cat-rep-baterias` y `cat-rep-placas`;
- 12 artículos de repuesto simples (`art-pantalla-1`, `art-bateria-1`, `art-placa-1`, …).

## Qué se puede probar

- **Sembrar datos**: elegir tipo (`services`, `articles`, `categories`, `attributes`) y
  cantidad (1 a 5000). Los servicios se generan con `makeServiceInputs` (ids `svc-ui-<n>`,
  categorías, variantes por marca/modelo, repuestos y tiempos coherentes); los artículos
  (`art-ui-<n>`), categorías hijas de `cat-repuestos` (`cat-ui-<n>`) y atributos (`a-ui-<n>`)
  también son coherentes. Los contadores se reinician al reiniciar datos o cambiar de backend.
- **Crear** un servicio con el formulario (id opcional, nombre, categoría, tiempo estimado,
  variantes en JSON, categorías de repuesto y repuestos extra en CSV).
- **Cargar** un servicio por id para traer su `revision` actual al formulario.
- **Actualizar** con la revisión esperada: si la revisión quedó vieja y el contenido cambió, el
  motor responde `SERVICE_STALE`; si es el mismo cambio reintentado, lo reconoce como reintento.
- **Borrar** un servicio (un id inexistente responde `SERVICE_NOT_FOUND`).
- **Buscar servicios** por texto con paginación por cursor.
- **Ofrecidos a categoría**: servicios ofrecidos a una categoría, sus ancestros o el catálogo
  completo.
- **Resolver variante**: con `serviceId` y los valores de equipo en JSON, muestra la variante
  ganadora y el tiempo efectivo, o el error del motor (por ejemplo `SERVICE_VARIANT_AMBIGUOUS`).
- **Respuestas del motor**: cada request queda en el log (método, ruta, estado HTTP, duración de
  cliente y servidor, badge ok/error con el código y el JSON formateado), incluidos los errores de
  red y las validaciones locales de JSON.

## API

Respuestas uniformes: éxito `{ ok: true, durationMs, ...payload }` HTTP 200; error
`{ ok: false, durationMs, error: { name, code, message } }`, con 404 para códigos
`*_NOT_FOUND`, 400 para el resto de los errores del motor y 500 `UNEXPECTED` para fallas
inesperadas.

| Método y ruta | Qué hace |
| --- | --- |
| `GET /api/state` | backend activo, `company`, `catalogName` (solo postgres), conteos y listas de categorías, atributos y artículos |
| `POST /api/backend` | cambia el backend (`{ backend: "memory" | "postgres" }`), lo recrea sembrado y devuelve el estado |
| `POST /api/reset` | recrea el backend actual con la base sembrada y devuelve el estado |
| `POST /api/seed` | siembra `{ kind, amount }` (1..5000) y devuelve `{ kind, amount, sampleIds, state }` |
| `GET /api/services?text=&limit=&cursor=` | búsqueda por nombre con cursor (`ServiceQueries.search`) |
| `POST /api/services` | alta de servicio (`CreateServiceInput` directo) |
| `GET /api/services/:id` | servicio y `revision` actual (`stateOf`) |
| `PUT /api/services/:id` | actualización con `{ input, expectedRevision }` |
| `DELETE /api/services/:id` | baja del servicio |
| `GET /api/offered?categoryId=&limit=&cursor=` | servicios ofrecidos a la categoría (`ServiceQueries.offeredTo`) |
| `POST /api/resolve` | resuelve variante con `{ serviceId, values }` (`ServiceQueries.resolveFor`) |

Estáticos: `GET /` (`public/index.html`), `/app.js`, `/api.js`, `/client.js`, `/views.js`,
`/store.js`, `/serviceForm.js`, `/queries.js` y `/styles.css`,
servidos desde una whitelist con `Cache-Control: no-store`. Rutas desconocidas responden 404 JSON y
métodos no soportados 405 JSON.
