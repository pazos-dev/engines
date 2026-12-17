# Jerarquía de categorías con herencia de atributos

Motor de catálogo. `Category` suma un padre único y la posibilidad de consultar hijos directos y
subárboles; el hijo hereda los atributos del padre y el motor sigue viendo `attributeIds` efectivo,
sin tocar `Article` ni sus comandos.

## Specs

S1. **Un padre por categoría, herencia automática.** Decisiones del dueño: "Un único padre por
categoría." y "Herencia automática de atributos." `Category` suma `parentId: string | null`; una
categoría sin padre es raíz. Una categoría hereda los atributos efectivos de su padre sin
declararlos; un artículo sigue teniendo una única categoría. `CreateCategoryInput` y
`UpdateCategoryInput` aceptan `parentId` (en la actualización, `null` la vuelve raíz y omitido
conserva el padre actual). No hay grupos de atributos ni entidades adicionales.

S2. **`attributeIds` efectivo, `ownAttributeIds` persistido, `parentId`.** Decisión del dueño:
"Mantén "attributeIds" como lista efectiva, "ownAttributeIds" como lista persistida y "parentId"
como referencia al padre." `Category` expone `attributeIds` con la lista efectiva (heredados +
propios), `ownAttributeIds` con solo los declarados por esta categoría —lo que se persiste— y
`parentId`. El constructor sigue aceptando `(id, name, attributeIds)` y sin padre la categoría queda
idéntica a hoy: "la categoría debe de devolverse igual y todo el motor sigue funcionando exactamente
asi" (L2). En `CategoryCommands.update`, cuando `attributes` se omite, se conserva
`ownAttributeIds`, no la lista efectiva; el adaptador persiste `ownAttributeIds`.

S3. **Orden determinista de raíz a la categoría actual.** Decisión del dueño: "Orden determinista
desde la raíz hasta la categoría actual." La lista efectiva ordena primero los atributos de los
ancestros de raíz a padre y después los propios; cada nodo aporta su orden declarado. La
profundidad del árbol no tiene tope fijo.

S4. **El hijo no redeclara un atributo heredado.** Decisión del dueño: "Rechazar atributos heredados
duplicados." Si `ownAttributeIds` repite un id ya heredado, la construcción falla con
`CATEGORY_INVALID` y un motivo que nombra el atributo; hay un solo dueño por atributo.

S5. **Padre existente y sin ciclos, también bajo concurrencia.** Decisión del dueño: "Impedir ciclos
incluso bajo concurrencia." El padre tiene que existir (`CATEGORY_NOT_FOUND` del padre) y no puede
ser la propia categoría ni un descendiente suyo; un ciclo se rechaza con `CATEGORY_INVALID`. La
comprobación y la escritura ocurren en el mismo tick en memoria y en la misma transacción en
Postgres: el adaptador toma un lock de escritura sobre la jerarquía de categorías (lock de la tabla
`categories` o advisory lock transaccional), relee la cadena y los descendientes, y recién entonces
escribe, así dos reparentados concurrentes no pueden cerrar un ciclo.

S6. **Al cambiar atributos de un padre o mover una categoría se validan los descendientes.** Decisión
del dueño: "Validar también los descendientes al modificar los atributos de un padre o mover una
categoría." La aplicación recorre el subárbol afectado y recalcula la lista efectiva de cada
descendiente con la regla pura de S7; si alguno redeclara como propio un atributo que ahora hereda,
rechaza con `CATEGORY_INVALID` antes de escribir nada. El adaptador repite la validación dentro de
la transacción de escritura (S5). Quitar atributos del padre no invalida a los hijos; agregarlos o
cambiar de padre se valida.

S7. **La resolución de atributos es una regla pura de dominio.** Decisión del dueño: "Mantener la
resolución de atributos como una regla pura de dominio, aunque el repositorio reconstruya la
categoría." Una función pura de `core/domain/category` recibe la cadena raíz→categoría y devuelve
la lista efectiva validando el duplicado; la usan la aplicación, la reconstrucción del adaptador en
memoria y el adaptador Postgres. El repositorio lee y reconstruye `Category` con atributos
efectivos, propios y `parentId`; `ArticleCommands` y `ArticleGuard` siguen consumiendo
`category.attributeIds` sin cambios.

S8. **Los snapshots de artículos existentes no se tocan.** Decisión del dueño: "Conservar los
snapshots de los artículos existentes." La herencia es dinámica —leer la categoría después de
cambiar al padre devuelve la lista nueva— pero los artículos ya construidos conservan la lista que
snapshotean al construirse: no se reescriben ni se migran. `Article` y sus casos de uso no cambian.

S9. **`createsVariant` sigue global en `Attribute`.** Decisiones del dueño: "Mantener
"createsVariant" global en Attribute." y "No crear grupos de atributos, entidades adicionales ni
modificar el modelo de variantes." El atributo heredado conserva su flag; no hay semántica por
categoría ni cambios en `ArticleVariant`.

S10. **Baja rechazada con hijos o artículos asociados.** Decisión del dueño: "Rechazar la eliminación
de categorías con hijos o artículos asociados." `CategoryCommands.remove` rechaza con
`CATEGORY_HAS_CHILDREN` si la categoría tiene subcategorías y el adaptador lo vuelve a comprobar
dentro de la transacción. Los artículos asociados siguen rechazándose por la FK de Postgres como
hoy, con el mismo error y mensaje (`la categoría … todavía tiene artículos: no se puede quitar
mientras la usen`); el adaptador en memoria no conoce artículos porque cada agregado tiene su
puerto separado.

S11. **Filtro de hijos directos en categorías.** Decisión del dueño: "Extender los filtros existentes
para consultar hijos directos…". `CategoryFilter` y `CategorySearchInput` suman `parentId?: string |
null`: omitido = todas, `null` = raíces, id = hijas directas. Se combina con `text` y la paginación
existentes, y la respuesta mantiene su forma (`items`, `total`, `offset`, `limit`). Un `parentId`
inexistente devuelve ventana vacía con total 0.

S12. **Filtro de artículos por todo un subárbol.** Decisión del dueño: "…y artículos de todo un
subárbol." `ArticleQueries.search` suma `categoryId?: string` y devuelve los artículos cuya
categoría es esa o cualquiera de sus descendientes, combinable con `text`, `cursor` y `counts`. El
subárbol se resuelve una sola vez con `CategoryRepository.findSubtree(categoryId)`, que devuelve
las categorías del subárbol, y `ArticleQueries` usa sus ids para que al filtro del puerto viaje
`categoryIds` (pertenencia): los adaptadores no conocen la jerarquía y no hay N+1. Un
`categoryId` inexistente devuelve ventana vacía con total 0. Cambio de contrato anotado:
`ArticleQueries` pasa a leer el puerto de categorías, como S24 de compatibilidad.

S13. **PostgreSQL: CTE recursivas, índices y sin N+1.** Decisiones del dueño: "Utilizar CTE
recursivas en PostgreSQL e índices adecuados." y "Evitar consultas N+1 y no asumir una profundidad
fija del árbol." `categories` suma `parent_id` nullable con FK a `categories(id)` e índice por
`parent_id`; el SQL generado se regenera con `pnpm generate:sql`. La cadena de ancestros y el
subárbol se leen con CTE recursivas sin profundidad fija; reconstruir una página de categorías
resuelve los atributos efectivos de toda la página en una lectura, no una por categoría.
`findSubtree` devuelve la categoría y todos sus descendientes en una sola consulta; el adaptador en
memoria recorre el árbol con el mismo alcance.

S14. **La consulta devuelve la jerarquía anidada.** Pedido del dueño: "si tiene que poder crear sub
categorias y poder mostrarlas tambien mostrar la gerarquia si no no tiene sentido." (L11).
`CategoryQueries.hierarchy({ rootId? })` devuelve un bosque ordenado de nodos
`{ category, children }`: sin `rootId`, todas las categorías que son raíz dentro del conjunto con
sus descendientes anidados; con `rootId`, el subárbol de esa categoría en un único nodo raíz
(lista vacía si no existe). `category` es la `Category` resuelta (lista efectiva, propios y
`parentId`). Hermanos y raíces se ordenan por nombre plegado y desempate por id, igual que
`search`; la profundidad no tiene tope. El armado es una función pura de dominio
(`buildCategoryTree`) y el puerto suma `findAll` para el bosque completo (en Postgres, cadenas y
atributos propios de todo el conjunto en lecturas en bloque, sin N+1); con `rootId` reusa
`findSubtree`.

## Tasks

| ID  | Specs          | Qué entrega                                                                                                                                                                                                 | Route  | Commit |
| --- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ |
| T1  | S1-S4, S7, S9  | Dominio: `Category` con `parentId`, `ownAttributeIds`, `attributeIds` efectivo y regla pura de resolución/validación; errores y tests unitarios                                                                 | inline | c9f5199 |
| T2  | S5, S6, S10, S11 | Aplicación y adaptador en memoria: comandos con padre, validación de descendientes y baja con hijos; filtro `parentId`; reconstrucción resuelta, validación en el mismo tick y `findSubtree`; tests            | inline | 26e027c |
| T3  | S5, S10, S13   | Postgres: DDL (`parent_id`, FK, índice) y SQL generado; CTE recursivas de cadena y subárbol; atributos efectivos por página en una lectura; validación transaccional con lock; baja con hijos; filtro `parentId`; tests de integración y de carrera de ciclos | inline | 9a26be3 |
| T4  | S8, S12        | Filtro de artículos por subárbol: `categoryIds` en el filtro del puerto, `categoryId` en `ArticleQueries` resolviendo el subárbol una vez; adaptadores en memoria y Postgres; tests y nota de contrato         | inline | 1ce715a |
| T5  | S1-S13         | README (modelo, puertos, esquema Postgres, consultas, errores y nota de contrato), sincronización de pendientes y gates `pnpm check`, `pnpm lint`, `pnpm format:check`                                        | inline | —      |
| T6  | S14            | Jerarquía consultable: `CategoryRepository.findAll`, regla pura `buildCategoryTree`, `CategoryQueries.hierarchy`, adaptadores en memoria y Postgres, README y tests                                              | inline | —      |

## Log

L1. Pedido del dueño: "A ver, vamos a hacer unos cuantos cambios en el motor. Primero que todo, en
categoría, ahora mismo un producto tiene un artículo, tiene una categoría. Eso está bien, que un
artículo tenga una categoría. Pero sucede lo siguiente: una categoría a veces varias categorías a
veces pueden compartir los mismos atributos. Un ejemplo, las categorías de lo que serían los
respuestos de un celular, pues van a compartir los mismos atributos. Entonces, yo tengo que estar
enlazando cada categoría aún a los atributos en cuestión. Mi idea es la siguiente: hacer una
jerarquía de categorías. Ejemplo, una categoría va a ser dispositivo. La otra categoría va a ser
pantalla. Pantallas, y la otra categoría va a ser no sé cualquier cosa. Entonces, la categoría
dispositivos comparten atributos en común. Como mismo pasa con los artículos y con las variantes que
suceda con las categorías. Digamos que la categoría dispositivo, todos los dispositivos van a tener
marca y modelo. Ya, entonces, la categoría de pantalla, pues va a tener marca marca modelo. Y puede
tener, por ejemplo, pulgada. Un ejemplo que te coloco. Ves, pulgada de la pantalla. Pero ya, pero ya
esa categoría no hay que indicarle también que va a tener marca y modelo, porque lo mismo va a
suceder con auriculares, o con o con no sé, flex de carga, con cualquier tipo de categoría, un
ejemplo que coloco. Entonces, la idea mía es que funcione como herencia. Ya, esta categoría va a
heredar los atributos del padre. Dime cómo se modela, cómo podemos modelar eso y cómo está hecho
para poder modelarlo de esa forma. O si mi razonamiento está equivocado."

L2. Corrección del dueño que descartó el diseño con sets de atributos y pidió el mínimo: "no esoty
deacuerdo pensaba en lago mas sensillo. darle a cateoñgoria la posibilad de herenciantiponsub
categorias y quebheredaran los ateibutos pero no haynque comolicar tanto al consultar lancategoria
debe de devolverse igual y todo el motor sigue funcionando exactamente asi nonhay que complicar
tsnto. te doy un ejemplo para que entiendas.

el atrticulo sigue teniendo una categoria. y esa categoria cuabdo se consulta tiene sus ateibutos.
asi no hay que cambiar mas nada del.motor solo añadir esa fucnionalidad. a categorianynlamposibilidad
de saber las subcategorias de un articulo para agrupar y eso."

L3. Aprobación y decisiones del dueño: "Apruebo el modelo mínimo propuesto.

Quiero mantener tanto la navegación por hijos directos como la posibilidad de filtrar artículos
incluyendo todos los descendientes de una categoría.

Mantén "attributeIds" como lista efectiva, "ownAttributeIds" como lista persistida y "parentId" como
referencia al padre.

Conserva las siguientes decisiones:

- Un único padre por categoría.
- Herencia automática de atributos.
- Orden determinista desde la raíz hasta la categoría actual.
- Rechazar atributos heredados duplicados.
- Validar también los descendientes al modificar los atributos de un padre o mover una categoría.
- Impedir ciclos incluso bajo concurrencia.
- Mantener "createsVariant" global en Attribute.
- Conservar los snapshots de los artículos existentes.
- Rechazar la eliminación de categorías con hijos o artículos asociados.
- Mantener la resolución de atributos como una regla pura de dominio, aunque el repositorio
reconstruya la categoría.
- Utilizar CTE recursivas en PostgreSQL e índices adecuados.
- Evitar consultas N+1 y no asumir una profundidad fija del árbol.
- Extender los filtros existentes para consultar hijos directos y artículos de todo un subárbol.

No crear grupos de atributos, entidades adicionales ni modificar el modelo de variantes.

Prepara la especificación ODD y el plan de implementación respetando la arquitectura actual, con el
mínimo impacto posible sobre Article y sus casos de uso."

L4. Nota de arquitectura para no esconderla: la FK de `articles.category_id` no tiene cascada y hoy
el rechazo de baja con artículos vive en el adaptador Postgres (`translateRemoval`), no en el motor;
S10 lo conserva así. `ArticleQueries` suma la lectura del puerto de categorías para resolver el
subárbol una sola vez (S12), cambio de constructor anotado como contrato.

L5. Ajuste de spec al nombre implementado: S12 y S13 nombran `CategoryRepository.findSubtree`, que
devuelve las categorías del subárbol y no solo ids; `ArticleQueries` mapea esas categorías a sus ids
para la pertenencia `categoryIds`. La tabla de tareas registra los commits T1 `c9f5199`, T2
`26e027c`, T3 `9a26be3`, T4 `1ce715a` y T5 `—`.

L6. Frontera del slice T1: 427 líneas autoradas (422 altas + 5 bajas), por encima de las ~400; el
commit gate exige registrar la frontera. El total del feature entre los commits T1-T4 es de ~3200
líneas autoradas (3086 altas + 122 bajas en `9e368df..1ce715a`). Forma de entrega, push y PR quedan
sin decidir.

L7. Detalle T2: el repositorio en memoria reusa la instancia inmutable guardada cuando su lista
efectiva ya coincide exactamente con la resuelta, y reconstruye una nueva cuando no coincide; así
`findById` devuelve la misma identidad que se acaba de guardar sin mutar nada.

L8. Diseño del test de concurrencia T3: usa dos transacciones reales con una barrera de dos vías en
lugar de `racingPool`, porque el lock `share row exclusive` de la tabla serializa a los escritores y
el patrón de read-hook de `racingPool` quedaría en deadlock.

L9. Notas de contrato T4: `ArticleQueries` recibe `CategoryRepository` como tercera dependencia (la
caché de conteos pasa al cuarto argumento); la clave de la caché de conteos incluye `categoryId`
cuando hay filtro; `catalogTotal` sigue siendo el total del catálogo completo, ajeno al filtro.

L10. Cierre T5: README sincronizado (modelo, `findSubtree`, esquema Postgres con `parent_id` FK e
índice, CTE recursivas, lock `share row exclusive` y resolución por lote, comandos y consultas con
`parentId`/`categoryId`, contrato de `ArticleQueries` y clave de caché, tabla de errores y scripts
con `pnpm lint` = oxlint); pendientes revisados sin ítems nuevos. `pnpm exec prettier --write` sobre
los seis archivos de catálogo indicados: exit 0. Gates desde la raíz: `pnpm lint` exit 0 (solo
warnings de `max-lines`); `pnpm format:check` exit 1 únicamente por 9 archivos preexistentes en
`.worktrees/identity-hardening/**`, fuera de catálogo; `pnpm check` exit 0 con build, typecheck y
tests verdes (catálogo: 46 archivos, 646 tests pasados; total del monorepo: 2526 tests pasados,
0 fallos).

L11. Pedido del dueño que amplía el alcance: "ahroa categoria debe poder crear sub categorias y
mostrarlas eso lo hace?" y después "si tiene que poder crear sub categorias y poder mostrarlas
tambien mostrar la gerarquia si no no tiene sentido." Crear subcategorías (`create` con `parentId`)
y listar hijas directas (`search({ parentId })`) ya existían (S1, S11); lo que faltaba era mostrar
la jerarquía completa, así que se agrega S14 y la tarea T6.
