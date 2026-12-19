# 01 — Catálogo y precios

## 1. Producto, variante y SKU

La distinción más importante del catálogo:

- **Producto** (`Product`): la ficha comercial. Tiene nombre, descripción, marca, imágenes, categorías, SEO. **No tiene stock ni se vende directamente.**
- **Variante** (`Variant`): la combinación concreta que se compra. Tiene **SKU**, precio, stock, peso/dimensiones, código de barras (EAN/GTIN). Siempre existe al menos una (producto "simple" = 1 variante).
- **Opciones** (`ProductOption`): los ejes de variación definidos en el producto (Talla: S/M/L · Color: rojo/azul). Cada variante tiene **un valor por opción**. Combinaciones inválidas simplemente no se crean.

```
Product "Polo básico"
 ├─ options: Talla [S, M, L], Color [Rojo, Azul]
 ├─ Variant SKU POLO-ROJ-S   (Rojo, S)  S/ 49.90  stock 12
 ├─ Variant SKU POLO-ROJ-M   (Rojo, M)  S/ 49.90  stock 0
 └─ Variant SKU POLO-AZU-M   (Azul, M)  S/ 54.90  stock 5
```

Reglas:
- El SKU es **único e inmutable**; si cambia el producto físico se crea otro SKU.
- Imágenes pueden asociarse al producto o a valores de opción (fotos del color rojo).
- Estado del producto: `draft` → `active` → `archived`. Nunca borrar productos con ventas: se **archivan** (los pedidos históricos los referencian).

## 2. Atributos y especificaciones

Diferenciar:
- **Opciones de variante**: generan SKUs (talla, color).
- **Atributos descriptivos / filtrables**: no generan SKUs (material, género, garantía meses). Sirven para filtros (facetas) y ficha técnica.

Modelado recomendado: tabla de definición de atributos (`AttributeDefinition`: código, tipo `text|number|boolean|select|multiselect`, unidad, si es filtrable) + valores por producto. Para flexibilidad sin migraciones, los valores pueden ir en **JSONB** indexado (GIN), manteniendo la definición en tabla para validar.

## 3. Categorías y colecciones

- **Categoría**: árbol jerárquico de navegación (Ropa › Hombre › Polos). Un producto tiene **una categoría principal** (breadcrumb, SEO canonical) y puede tener secundarias.
  - Modelado de árbol: `parentId` + **ruta materializada** (`path` = `ropa/hombre/polos`) o `ltree` de PostgreSQL para consultar subárboles rápido.
- **Colección**: agrupación de marketing, no jerárquica.
  - **Manual**: lista de productos ordenada a mano.
  - **Automática / inteligente**: definida por reglas (`tag = verano` y `precio < 100`).
  - Las colecciones son el **objetivo** natural de las promociones ("20 % en la colección Verano").
- **Etiquetas** (`tags`): texto libre para reglas y búsquedas internas.
- **Marca** (`Brand`): entidad propia (filtro, página de marca).

## 4. Tipos de producto especiales

| Tipo | Descripción | Implicancias |
|------|-------------|--------------|
| **Simple** | 1 variante | El caso normal |
| **Con variantes** | N variantes por opciones | Selector en la ficha |
| **Kit / bundle** | Compuesto por otros SKUs ("Pack 3 polos") | Stock = mínimo de los componentes; al vender descuenta componentes; precio propio |
| **Digital** | Descarga, licencia | Sin envío; entrega por email/enlace con expiración |
| **Servicio** | Instalación, garantía extendida | Sin stock; puede ir ligado a otro producto |
| **Gift card** | Saldo prepago | No es venta de bien; tratamiento tributario especial (ver doc 08 y 10) |
| **Regalo no vendible** | Solo se entrega por promoción | `isSellable = false`, tiene SKU y stock propio en el ERP |

Bundle vs promoción: un **bundle** es un producto fijo con SKU propio. Un "lleva A + B y paga menos" flexible es una **promoción** (doc 03).

## 5. Precios

### 5.1 Conceptos
| Concepto | Descripción |
|----------|-------------|
| **Precio base** | Definido en el ERP por variante (fuente de verdad) |
| **Precio de venta** | Precio vigente para el cliente, **con IGV incluido** (obligatorio mostrar precio final en Perú) |
| **Precio de referencia / tachado** (`compareAtPrice`) | Precio anterior mostrado tachado. **Debe ser un precio realmente cobrado antes**, si no es publicidad engañosa (doc 10) |
| **Costo** | Costo de adquisición (solo ERP, nunca expuesto). Base del margen |
| **Precio mínimo** | Piso por debajo del cual ninguna promoción puede dejar el producto (protege margen) |

### 5.2 Listas de precios
Una `PriceList` permite tener varios precios para el mismo SKU según contexto:
- Canal (web, tienda física, mayorista).
- Segmento de cliente (VIP, B2B con RUC).
- Vigencia (`startsAt`, `endsAt`) → **precios programados** (rebaja de temporada sin tocar el precio base).
- Precio por volumen (escalas: 1–5 u. S/ 10; 6+ u. S/ 9).

Resolución del precio: la lista **más específica y vigente** gana (prioridad explícita). Siempre debe existir una lista por defecto.

### 5.3 Precio rebajado vs promoción
- **Rebaja de precio** (lista de precios / `compareAtPrice`): cambia el precio mostrado en catálogo. Simple, visible en listados, sin condiciones.
- **Promoción** (doc 03): se calcula en el carrito según condiciones (cantidades, montos, cupones). Puede no verse en el listado.

Regla práctica: si el descuento **no tiene condiciones**, es una rebaja de precio; si tiene condiciones, es una promoción.

### 5.4 Historial de precios
> **Implementado (back-erp, `products`):** el precio tachado se acepta solo si no supera el mayor precio vigente en los **últimos 30 días** según este historial (Indecopi no fija un plazo; es una política prudente, movible a `business_policies`).

Guardar **historial de precios por SKU** (`PriceHistory`: precio, desde, hasta, motivo). Sirve para:
- Demostrar ante Indecopi que el precio tachado fue real.
- Analítica de elasticidad.
- Alertas de "bajó de precio" a clientes con el producto en wishlist.

## 6. Disponibilidad en el e-commerce

El stock real vive en el ERP. El e-commerce guarda una **proyección**:
- `availableQuantity` por SKU (stock físico − reservado − stock de seguridad).
- `availabilityStatus`: `in_stock`, `low_stock` (umbral), `out_of_stock`, `preorder`, `backorder`.
- Política al agotarse: ocultar, mostrar "agotado", permitir **preventa** o **avisarme cuando llegue** (doc 09).

Mostrar "quedan 3 unidades" **solo si es verdad** (escasez falsa = patrón oscuro, doc 10).

> **Implementado:** la tienda muestra por variante el estado que proyecta el ERP y las unidades solo cuando son pocas (`low_stock`, ≤ 5); una ficha agotada sigue visible con su precio y va al final de los listados. Preventa y «avísame cuando llegue» quedan pendientes.

## 7. Búsqueda y SEO

- Búsqueda: empezar con **PostgreSQL full-text** (`tsvector` en español, `unaccent`, `pg_trgm` para tolerancia a errores). Migrar a Meilisearch/Algolia solo si hace falta.
  > **Implementado (back-ecommerce, `catalog`):** texto completo en español sin tildes y por prefijo (título, subtítulo, etiquetas, descripción), marca, SKU exacto y tolerancia a errores de tipeo en el título; filtros por categoría, marca, precio, con stock y en oferta; orden por relevancia, novedad, precio o nombre, con los agotados al final; facetas de marca, precio, stock y oferta. Faltan los atributos filtrables y la valoración.
- Facetas: categoría, marca, precio (rangos), atributos filtrables, disponibilidad, valoración.
- SEO: `slug` único por producto y categoría, **historial de slugs** para redirecciones 301, meta title/description, datos estructurados `Product` + `Offer` + `AggregateRating`.

## 8. Implicancias para la base de datos

- `products`, `product_options`, `product_option_values`, `variants`, `variant_option_values`.
- `categories` (árbol), `product_categories`, `collections`, `collection_rules`, `collection_products`, `brands`, `tags`.
- `attribute_definitions` + valores (JSONB o tabla EAV acotada).
- `media` (imágenes con orden, alt text, variante/opción asociada).
- `price_lists`, `price_list_entries` (con vigencia y escalas), `price_history`.
- `slug_redirects`.
- En `ecommerce_db` el precio/stock son **proyecciones** con `version`/`updatedAt` del evento para ignorar eventos atrasados.
