# Base de datos — guía de uso y convenciones

Dos bases PostgreSQL independientes (una por bounded context), modeladas con **Prisma 7.10.1** (última estable; la 8.0 está en RC). El diseño funcional está en `docs/domain/` (sobre todo el doc 12).

| Base | Proyecto | Tablas | Enums | Archivos de esquema |
|------|----------|--------|-------|---------------------|
| `ecommerce_db` | `back-ecommerce/prisma` | 121 | 63 | 15 (uno por módulo) |
| `erp_db` | `back-erp/prisma` | 148 | 65 | 11 (uno o dos módulos por archivo) |

## 1. Estructura

```
back-<app>/
  prisma.config.ts                 schema en carpeta, migraciones, seed
  prisma/
    schema/*.prisma                esquema dividido por módulo (base.prisma = generator + datasource)
    migrations/
      20261202000000_init/         tablas, enums, índices, FK (generado por Prisma)
      20261202000100_constraints_and_triggers/   CHECK, triggers, secuencias (escrito a mano)
      20261202000200_…/            correcciones posteriores (solo ecommerce: índice parcial de value_accounts)
    seed/*.sql + index.ts          datos de referencia y configuración inicial (idempotentes)
    tests/verify-database.ts       verificación con PostgreSQL en WASM (PGlite)
  src/generated/prisma/            cliente tipado (generado, no se versiona)
```

## 2. Puesta en marcha local

PostgreSQL 17 del proyecto escucha en el puerto **5433** del host (el 5432 lo usa otro PostgreSQL local, `postgresql-local`). Bases: `ecommerce_db`, `erp_db` y sus `*_shadow` (las usa `prisma migrate dev`).

```powershell
docker compose up -d --wait postgres
```
```powershell
Copy-Item back-ecommerce/.env.example back-ecommerce/.env; Copy-Item back-erp/.env.example back-erp/.env
```
```powershell
pnpm --filter "./back-*" db:deploy
```
```powershell
pnpm --filter "./back-*" db:seed
```
```powershell
pnpm db:generate
```

Sin Docker se puede verificar todo igual (migraciones + semillas + reglas de integridad):
```powershell
pnpm db:verify
```

## 3. Convenciones (doc 12 §1)

| Tema | Regla en el esquema |
|------|---------------------|
| Ids | `@default(uuid(7)) @db.Uuid` (UUID v7, lo genera el cliente de Prisma). Producto y variante usan **el mismo id en ambas bases** |
| Dinero | `BigInt` en **céntimos** (`…Cents`). Costos unitarios de inventario y compras: `Decimal(20,6)`; cantidades: `Decimal(18,4)` en el ERP |
| Fechas | `@db.Timestamptz(6)` (UTC); fechas de negocio `@db.Date` |
| `updatedAt` | `@default(now()) @updatedAt` → también tiene valor por defecto en la BD (sirve para SQL directo) |
| Concurrencia | `version Int` en raíces de agregado (`orders`, `carts`, `promotions`, `stock_balances`, `warehouse_stocks`, …) |
| Nombres | Modelos `PascalCase` singular; tablas y columnas `snake_case` (`@@map` / `@map`) |
| JSONB | Parámetros flexibles (condiciones/acciones de promociones, reglas, atributos) **validados con Zod** en la aplicación |
| Usuarios del ERP | Los campos `…ByUserId` guardan el id **sin FK** (como la auditoría); solo `iam` y `approvals` tienen relación real con `users` |
| Personal en el e-commerce | `…ByStaffId` = id del usuario del ERP (sin FK: es otra base) |

### Agregar campos o modelos
1. Escribir los campos en `camelCase` sin `@map` y ejecutar el transformador (idempotente):
   ```powershell
   node scripts/prisma-snake-case.mjs back-erp/prisma/schema
   ```
2. `pnpm --filter ./back-erp db:format` y `db:validate`.
3. `pnpm --filter ./back-erp db:migrate` (con Docker) para generar la migración.
4. Reglas que Prisma no modela (CHECK, triggers): **nueva** migración SQL escrita a mano. Nunca editar migraciones ya aplicadas.

> Prisma no gestiona `CHECK` ni triggers, así que no los borra en migraciones futuras. Los **índices parciales** sí van en el esquema (`where: raw(...)`, preview `partialIndexes`).
>
> Los **índices por expresión** (búsqueda del catálogo de la tienda: GIN sobre `catalog_search_document(...)` y trigramas del título) van solo en SQL: Prisma 7 no los modela ni los borra. Las funciones que usan van calificadas con `public.` porque PostgreSQL construye el índice con un `search_path` seguro.
>
> En la condición de un índice parcial **no usar `IN (...)`**: PostgreSQL la guarda como `= ANY (ARRAY[...])` y Prisma detecta una diferencia permanente. Usar `=`, `<>`, `IS NULL`, `AND`.
>
> Después de cada cambio, comprobar que no hay diferencias (las dos salidas deben decir *empty migration*):
> ```powershell
> npx prisma migrate diff --from-config-datasource --to-schema prisma/schema --script
> ```
> ```powershell
> npx prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema --script
> ```

## 4. Reglas que garantiza la base de datos

Además de FK, únicos e índices, la migración `constraints_and_triggers` impone:

**ecommerce_db**
- Pedidos desde `#10001`; un solo carrito **activo** por cliente; cupones normalizados en MAYÚSCULAS.
- Límites de promoción y presupuesto (`used_count + reserved_count <= usage_limit_total`).
- Regalos con **valor referencial** obligatorio (SUNAT); reembolsos ≤ cobrado; reseñas 1–5; NPS 0–10.
- Saldo a favor / gift card nunca negativos; una cuenta de puntos y una de saldo por cliente.
- **Solo inserción**: `audit_logs`, `consents`, `order_events`, `value_transactions`.
- Textos legales: una versión publicada es **inmutable**.
- Reseñas (migración `20261228000000_reviews`): una compra verificada apunta a una línea de un pedido **del mismo cliente y producto** (trigger `trg_reviews_guard`; producto y cliente no cambian); publicada ⇔ fecha de publicación y moderador; rechazada ⇔ código de la guía; respuesta con texto, fecha y autor juntos; un reporte por cliente y reseña; una solicitud de reseña por pedido (`review_requests`).
- Preguntas y respuestas (migración `20261229000000_product_questions`): pregunta de 10 a 500 caracteres y respuesta de 2 a 2 000; publicada ⇔ fecha de publicación, rechazada ⇔ código de la guía, moderada ⇔ moderador; la respuesta del personal está siempre publicada por quien la escribió, y la de un cliente es siempre de un comprador verificado.
- Encuestas (migración `20261230000000_feedback_surveys`): código en minúsculas; correo de la invitación en minúsculas y una invitación por encuesta y pedido; la categoría NPS corresponde al puntaje; comentario de 1 a 2 000 caracteres y temas de la lista; una respuesta solo para una invitación **ya respondida** de la misma encuesta y cliente (trigger `trg_survey_responses_guard`); un seguimiento por respuesta, cerrado ⇔ fecha y quién lo cerró, con nota.
- Programa de puntos (migración `20261231000000_loyalty_points`): el programa activo tiene fecha de inicio y da puntos; de 1 a 8 montos de canje, cupón de 1 a 365 días y vencimiento de 1 a 60 meses o ninguno; signo por tipo de movimiento (`earn`/`bonus`/`refund`/`issue` positivos, `redeem`/`expire`/`revert` negativos, `adjust` cualquiera); solo los débitos apuntan a un lote (`source_transaction_id`) y solo canjes y devoluciones a un código de cupón; un `earn` por cuenta y pedido y una devolución por cupón (índices únicos parciales); `promotions.managed_by` solo `loyalty`.
- Segmentos (migración `20270101000000_customer_segments`): pedidos y gasto de los últimos 365 días en `customer_metrics`, valores no negativos y no más pedidos en el año que en total, RFM completo con puntajes de 1 a 5 o vacío, NPS de 0 a 10; código de segmento en minúsculas (`[a-z0-9_]{3,60}`), reglas solo y siempre en los dinámicos, `version` y autor; quién agregó a cada miembro de un estático; la elegibilidad `segment` de una promoción guarda el id del segmento (índice parcial).
- Marketing (migración `20270102000000_marketing_flows`): flujos con tema, segmento, días sin comprar (solo y siempre en win-back, 30–730), prioridad 0–100, fecha de activación y `version`. Los pasos van de 1 a 5, con cupón y días de validez juntos (1–90). Las inscripciones activas tienen próxima ejecución y las salidas tienen motivo; hay una por flujo y contexto (índice único parcial). Las campañas tienen tema, plantilla, estados con sus fechas y versión de contenido fuera de borrador. Sus destinatarios (`marketing_campaign_recipients`) son pendientes, enviados u omitidos con motivo. `marketing_settings` tiene una sola fila con el tope semanal (0–20). Las preferencias aceptan solo temas conocidos, los avisos de precio guardan el precio al suscribirse y el umbral debe ser menor, y los correos de los avisos van en minúsculas.

**erp_db**
- **Stock nunca negativo**; reservado ≤ disponible por almacén; una ubicación por defecto por almacén; saldo único por (SKU, ubicación, lote, estado).
- `stock_movements` es un **ledger inmutable**.
- **Partida doble**: un asiento solo pasa a `posted` si Σ debe = Σ haber (≥ 2 líneas) y su periodo está **abierto**; contabilizado = inmutable (solo puede marcarse `reversed` con un extorno). Flujo obligatorio: crear en `draft` → insertar líneas → `UPDATE … SET status = 'posted'`.
- Comprobantes: una vez enviados, sus datos fiscales no cambian (se corrige con nota de crédito); toda NC/ND referencia un comprobante.
- **Separación de funciones**: nadie decide su propia solicitud de aprobación.
- Empresa única (`company.id = 1`), liquidaciones de Culqi cuadradas, pagos ≤ cuotas, etc.

`pnpm db:verify` comprueba estas reglas: 72 casos en `ecommerce_db` y 23 en `erp_db`.

## 5. Patrones de uso (para los repositorios)

**Reserva de stock síncrona** (doc 17 §3.4) — atómica, sin lecturas previas:
```sql
UPDATE stock_summaries
   SET network_reserved = network_reserved + $2, version = version + 1
 WHERE variant_id = $1 AND online_available - network_reserved >= $2
RETURNING version;   -- 0 filas = sin stock
```

**Correlativos sin huecos** (comprobantes, Libro de Reclamaciones, documentos):
```sql
UPDATE invoice_series SET next_number = next_number + 1
 WHERE doc_type = $1 AND series = $2
RETURNING next_number - 1 AS number;   -- dentro de la misma transacción que el INSERT
```
Para el Libro de Reclamaciones se usa `complaint_counters` por año; para los demás documentos, `sequence_counters`.

**Límite de cupón** — el CHECK de la BD es la última defensa:
```sql
UPDATE promotions SET reserved_count = reserved_count + 1 WHERE id = $1;  -- falla si supera el límite
```

## 6. Pendientes de datos (no son código)

| Dato | Cómo cargarlo |
|------|---------------|
| ~~Ubigeo INEI~~ ✅ | Cargado con la semilla `02_ubigeo.sql` (tienda) y `03_ubigeo.sql` (ERP), generadas con `node scripts/ubigeo/build-ubigeo-seed.mjs <ubigeo_distrito.csv> [<commit>]` desde el CSV de [ubigeo-peru-aumentado](https://github.com/jmcastagnetto/ubigeo-peru-aumentado) (MIT, datos de 2021): 1 892 distritos, 196 provincias y 25 departamentos, nombres en mayúsculas como el INEI. ⚠️ Contrastar con el listado vigente del INEI: faltaría San Antonio (Mariscal Nieto, Moquegua), que venía sin código INEI, y cualquier distrito creado después de 2021; Santa María de Huachipa viene como `150144`. Para actualizarlo: bajar un CSV con las columnas `inei`, `departamento`, `provincia`, `distrito`, correr el script (valida antes de escribir) y `pnpm db:seed` (idempotente: actualiza los nombres) |
| **PCGE completo** y subcuentas imputables | Con el contador, vía `imports`. Hoy solo están las cuentas de 2 dígitos |
| **Empresa** (RUC, razón social, régimen) | Al configurar el ERP |
| **Tipos de detracción** | Los mantiene el contador (`detraction_types`) |
| **Primer usuario admin** | Comando de la aplicación (cuando exista el backend) |
| Textos legales | Los redacta el abogado y se publican como versiones |
