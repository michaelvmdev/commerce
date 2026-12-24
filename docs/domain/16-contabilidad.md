# 16 — Contabilidad en el ERP

Cómo convertir todo lo que pasa en el negocio (ventas, compras, inventario, cobros, pagos) en **contabilidad**: asientos, libros, estados financieros y la información para declarar impuestos.

> ⚠️ Este documento define **cómo debe funcionar el sistema**. El **plan de cuentas definitivo, las cuentas de cada asiento, el régimen tributario y las políticas contables los decide el contador**. Las cuentas de los ejemplos son referenciales del PCGE. Montos en UIT, tasas y plazos van como configuración con vigencia.

---

## 1. Por qué el ERP debe generar la contabilidad

Si cada venta, compra y movimiento de stock ya está registrado con su detalle, volver a tipearlos en el sistema del contador es duplicar trabajo y fuente de errores. El modelo correcto:

```
 Módulos operativos (auxiliares / subledgers)            Contabilidad general (libro mayor)
 ┌──────────────────────────────────────────┐   reglas de    ┌──────────────────────────────────┐
 │ ventas · billing · receivables           │ contabilización│ asientos (libro diario)          │
 │ compras · payables · treasury            │ ─────────────► │ libro mayor · balance de         │
 │ inventario (movimientos valorizados)     │  automáticas   │ comprobación · estados financieros│
 │ activos fijos · (planilla importada)     │                │ libros electrónicos (PLE)         │
 └──────────────────────────────────────────┘                └──────────────────────────────────┘
                                                  ▲
                                   asientos manuales (ajustes, cierre) aprobados
```

- Los **auxiliares** son la fuente de verdad del detalle (qué cliente debe qué factura).
- La **contabilidad general** resume en cuentas. Siempre debe cuadrar con los auxiliares: saldo de la cuenta 12 = total de cuentas por cobrar; cuenta 42 = cuentas por pagar; cuenta 20 = valorización del inventario.

---

## 2. Marco normativo (resumen)

| Tema | Qué rige |
|------|----------|
| **Plan de cuentas** | **Plan Contable General Empresarial (PCGE)**, versión 2019 publicada por el Consejo Normativo de Contabilidad, homologado con las NIIF (si hay contradicción, prevalecen las NIIF) |
| **Normas contables** | NIIF completas o **NIIF para las PYMES**, según el tamaño de la empresa (definir con el contador) |
| **Libros obligatorios** | Dependen del **régimen tributario** y de los **ingresos anuales en UIT** (§10) |
| **Libros electrónicos** | PLE / SLE; registros de compras y ventas vía **SIRE** (docs 14 y 15) |
| **Impuesto a la Renta** | Según régimen: en el **Régimen MYPE Tributario**, 10 % hasta 15 UIT de renta neta y 29.5 % sobre el exceso; límite de 1 700 UIT de ingresos. UIT 2026 = **S/ 5 500** |
| **IGV** | 18 %, declaración y pago mensual |
| **Tipo de cambio** | SBS: operaciones al tipo de cambio de la fecha; al cierre, activos al **compra** y pasivos al **venta** (promedio ponderado de cierre publicado por la SBS) |

**Decisión de negocio previa (con el contador): el régimen tributario** (RMT o General). Cambia la tasa de renta, los pagos a cuenta y los libros obligatorios.

---

## 3. Plan de cuentas (PCGE)

### 3.1 Estructura
| Elemento | Contenido | Ejemplos |
|----------|-----------|----------|
| 1 | Activo disponible y exigible | 10 Efectivo y equivalentes · 12 Cuentas por cobrar comerciales · 16 Cuentas por cobrar diversas |
| 2 | Activo realizable | 20 Mercaderías · 28 Existencias por recibir |
| 3 | Activo inmovilizado | 33 Propiedad, planta y equipo · 34 Intangibles · 39 Depreciación y amortización acumuladas |
| 4 | Pasivo | 40 Tributos por pagar (incluye IGV) · 41 Remuneraciones · 42 Cuentas por pagar comerciales · 46 Cuentas por pagar diversas |
| 5 | Patrimonio | 50 Capital · 59 Resultados acumulados |
| 6 | Gastos por naturaleza | 60 Compras · 61 Variación de existencias · 62 Personal · 63 Servicios de terceros · 64 Tributos · 65 Otros gastos de gestión · 67 Gastos financieros · 68 Depreciación y provisiones · 69 Costo de ventas |
| 7 | Ingresos | 70 Ventas · 74 Descuentos, rebajas y bonificaciones concedidos · 75 Otros ingresos · 77 Ingresos financieros · 79 Cargas imputables a cuentas de costos y gastos |
| 8 | Saldos intermediarios | Margen comercial, valor agregado, resultado |
| 9 | Contabilidad analítica | Gastos por **función**: administración, ventas, financieros |

### 3.2 La particularidad peruana: gasto por naturaleza + destino
En Perú los gastos se registran **dos veces**: por **naturaleza** (elemento 6: ¿qué es? servicios, personal) y por **función o destino** (elemento 9: ¿para qué área? ventas, administración), usando la cuenta **79** como contrapartida. Esto permite el estado de resultados por función. El sistema debe:
- Pedir (o deducir) el **destino / centro de costo** en cada gasto.
- Generar el **asiento de destino** automáticamente.

### 3.3 Requisitos del plan de cuentas en el sistema
- Jerárquico (2, 3, 4, 5+ dígitos); solo las cuentas del último nivel son **imputables** (reciben asientos).
- Por cuenta: naturaleza (deudora/acreedora), tipo (activo, pasivo…), moneda, si exige **tercero** (RUC/DNI), **documento**, **centro de costo**, si es monetaria (para diferencia de cambio).
- Subcuentas propias de la empresa: ej. una cuenta 10 por cada cuenta bancaria, una para la **cuenta de detracciones** del Banco de la Nación (fondos restringidos), una cuenta por cobrar específica para **Culqi**.

---

## 4. Asientos contables

### 4.1 Estructura
**Cabecera**: número (correlativo por periodo y diario — el **CUO** que piden los libros electrónicos), fecha contable, periodo, **diario** (ventas, compras, caja y bancos, inventarios, general, apertura, cierre), glosa, documento de origen (tipo + id), estado, creado/aprobado por.

**Líneas**: cuenta, **debe**, **haber**, moneda original, monto en moneda original, tipo de cambio, **tercero** (tipo y número de documento), comprobante (tipo, serie, número, fecha), centro de costo, fecha de vencimiento (para cuentas por cobrar/pagar), glosa.

### 4.2 Reglas inquebrantables
1. **Partida doble**: Σ debe = Σ haber en cada asiento (en moneda funcional). Validado en el dominio **y** en la BD.
2. **Inmutabilidad**: un asiento **contabilizado** no se edita ni se borra. Se corrige con un **extorno** (asiento inverso) y un asiento nuevo.
3. **Periodos**: no se registra en periodos **cerrados**.
4. **Trazabilidad**: todo asiento automático apunta a su documento de origen, y todo documento sabe qué asiento generó.
5. **Moneda funcional PEN**: los montos en USD se guardan también en su moneda original con su tipo de cambio.

### 4.3 Estados
`draft` (manual, editable) → `pending_approval` (asientos manuales) → `posted` (contabilizado) → `reversed` (extornado, con referencia al extorno).

---

## 5. Contabilización automática (reglas)

Cada evento de negocio tiene una **regla de contabilización**: una plantilla que dice qué cuentas cargar y abonar y de dónde sale cada monto. Las reglas son **configuración** (las mantiene el contador), no código.

```
Regla "Venta e-commerce con boleta"
  cuando: InvoiceIssued (tipo boleta, canal e-commerce)
  líneas:
    DEBE  cuenta por cobrar a Culqi (16xx)    ← total
    HABER 70 Ventas (según categoría)         ← base imponible por línea
    HABER 40111 IGV                           ← IGV
```

Selección de cuentas por **dimensiones**: categoría del producto, tipo de afectación del IGV, canal, medio de pago, categoría de gasto del proveedor, cuenta bancaria, moneda.

### 5.1 Ejemplos de asientos (referenciales)

**Compra de mercadería (factura del proveedor)**
| Cuenta | Debe | Haber |
|--------|------|-------|
| 60 Compras — mercaderías | 1 000.00 | |
| 40 IGV — crédito fiscal | 180.00 | |
| 42 Cuentas por pagar comerciales — proveedor | | 1 180.00 |

**Ingreso al almacén (destino de la compra)**
| Cuenta | Debe | Haber |
|--------|------|-------|
| 20 Mercaderías | 1 000.00 | |
| 61 Variación de existencias | | 1 000.00 |

**Venta e-commerce (boleta) — ingreso**
| Cuenta | Debe | Haber |
|--------|------|-------|
| 16 Cuenta por cobrar — Culqi | 118.00 | |
| 70 Ventas — mercaderías | | 100.00 |
| 40 IGV — débito fiscal | | 18.00 |

**Costo de la venta (al despachar, al costo promedio)**
| Cuenta | Debe | Haber |
|--------|------|-------|
| 69 Costo de ventas | 55.00 | |
| 20 Mercaderías | | 55.00 |

**Liquidación de Culqi (cobro neto de comisión)**
| Cuenta | Debe | Haber |
|--------|------|-------|
| 10 Banco — cuenta corriente | 113.28 | |
| 63 Servicios de terceros — comisión de la pasarela | 4.00 | |
| 40 IGV — crédito fiscal de la comisión | 0.72 | |
| 16 Cuenta por cobrar — Culqi | | 118.00 |

**Pago a proveedor de servicio con detracción**
| Cuenta | Debe | Haber |
|--------|------|-------|
| 42 Cuentas por pagar — proveedor | 1 180.00 | |
| 10 Banco — cuenta corriente | | 1 038.40 |
| 10 Banco — pago de detracción (o 40 si se registra como obligación) | | 141.60 |

**Devolución con nota de crédito**: asiento inverso de la venta (70/40 al debe, 16 o 12 al haber) + reingreso del costo (20 al debe, 69 al haber) al costo con que salió.

**Depreciación mensual**: 68 Depreciación (debe) / 39 Depreciación acumulada (haber) + asiento de destino.

### 5.2 Mapa evento → asiento
| Evento / documento | Asiento |
|--------------------|---------|
| Comprobante de venta emitido | Venta (12 ó 16 / 70 / 40) |
| Despacho (salida de stock) | Costo de ventas (69 / 20) |
| Nota de crédito de venta | Extorno parcial/total de venta + reingreso de costo |
| Liquidación de Culqi | Banco / comisión / IGV / cuenta por cobrar a Culqi |
| Cobro B2B | 10 / 12 (+ retención recibida 40 / 12) |
| Factura de proveedor | 60 ó 6x / 40 / 42 (+ asiento de destino) |
| Recepción de mercadería | 20 / 61 (o 28 si se usa existencias por recibir) |
| Pago a proveedor | 42 / 10 (+ detracción) |
| Ajuste de inventario (merma/desmedro) | 69 o 65/68 / 20 según el motivo |
| Diferencia de cambio (cierre) | 676 pérdida / 776 ganancia |
| Depreciación | 68 / 39 |
| ITF de cada movimiento bancario | 64 / 10 |
| Planilla (importada) | 62 / 40 / 41 |

---

## 6. Reconocimiento de ingresos — un punto que hay que decidir

- **Tributario**: el comprobante se emite al recibir el pago (doc 15 §5.1) y en ese momento nace el **IGV**.
- **Contable (NIIF 15)**: el ingreso se reconoce cuando el **control del bien pasa al cliente**, normalmente a la **entrega**.

En el e-commerce el cliente paga hoy y recibe en 2–5 días. Dos opciones:
| Opción | Cómo | Cuándo usarla |
|--------|------|---------------|
| **A. Ingreso al emitir** | La venta se registra en la cuenta 70 con el comprobante | Simple; diferencia menor si las entregas son rápidas. Muchas PYMES lo hacen así |
| **B. Ingreso a la entrega** | Al emitir: cobro contra un **pasivo de anticipo/ingreso diferido**; al `ShipmentDelivered`: se reclasifica a ventas | Exacto según NIIF; necesario si hay preventas o entregas largas |

El sistema debe poder hacer **ambas** con reglas de contabilización; la elección es del contador.

Otros casos que **siempre** son pasivo hasta que se usan: **gift cards** vendidas, **puntos** de fidelización y **saldo a favor** (doc 08), y **anticipos** de clientes B2B (doc 15).

---

## 7. Moneda extranjera

- Moneda funcional y de registro: **PEN**.
- Cada operación en USD se registra al tipo de cambio de **su fecha** (SBS, compra o venta según la operación). Si no hay publicación ese día, se usa el último anterior.
- **Cierre de cada mes**: las partidas monetarias en USD (bancos, cuentas por cobrar y por pagar) se **actualizan**: activos al tipo de cambio **compra** y pasivos al **venta** de cierre → asiento de **diferencia de cambio** (776 ganancia / 676 pérdida).
- Al cobrar o pagar se realiza la diferencia de cambio entre el tipo de la factura (o del último cierre) y el del pago.

---

## 8. Activos fijos

| Elemento | Regla |
|----------|-------|
| Registro | Código, descripción, categoría, ubicación, responsable, fecha de adquisición y de inicio de uso, costo, factura de origen |
| Depreciación | Método lineal; **vida útil contable** (política de la empresa) y **tasa tributaria máxima** (Reglamento de Renta) pueden diferir → diferencias temporales |
| Asientos | Depreciación mensual automática (68/39 + destino) |
| Bajas | Venta, robo, obsolescencia → asiento de baja y resultado |
| Registro de Activos Fijos | Libro exigido según régimen; el sistema lo genera desde estos datos |
| Umbral | Bienes de bajo costo pueden ir directo a gasto (política y límite tributario a validar) |

Para un e-commerce pequeño los activos son pocos (laptops, estanterías, equipos de almacén), pero conviene registrarlos desde el inicio.

---

## 9. Cierres

### 9.1 Cierre mensual (lista de verificación)
1. Todos los comprobantes de venta emitidos y aceptados por SUNAT; cierre diario de ventas sin excepciones (doc 15 §10).
2. Facturas de proveedor del mes registradas; propuesta del SIRE conciliada (docs 14 y 15).
3. Conciliaciones bancarias al día (incluida la cuenta de detracciones y las liquidaciones de Culqi).

   > **Implementado (fase 4, `treasury`):** extractos por cuenta con sus líneas conciliadas, las pendientes y las partidas en tránsito (doc 14 §8.5). Falta la cuenta de detracciones propia y el asiento de comisiones e ITF.
4. Inventario: movimientos valorizados; saldo de la cuenta 20 = valorización del inventario.
5. **Auxiliares = mayor**: cuentas por cobrar (12/16), por pagar (42), anticipos.
6. Depreciación, provisiones (cobranza dudosa, vacaciones…), **diferencia de cambio**.
7. Asientos de destino generados.
8. Liquidación de **IGV** del mes: débito fiscal − crédito fiscal − percepciones − retenciones = IGV a pagar (o saldo a favor). Pago a cuenta de **renta**. Reporte para la declaración mensual.

   > **Implementado (fase 4, `reports`):** `GET /reports/igv?period=YYYY-MM` arma la liquidación simplificada: **débito** = IGV de las boletas, facturas y notas (las de crédito restan) emitidas en el mes, sin borradores ni rechazadas y en soles con su tipo de cambio, con cuántas siguen sin respuesta de SUNAT (la cifra puede cambiar); **crédito** = IGV de las facturas de proveedor registradas en ese periodo tributario (sin borradores ni anuladas). Da IGV a pagar o saldo a favor. **Pendiente:** saldo a favor del mes anterior, percepciones y retenciones, crédito fiscal condicionado a la bancarización y al SIRE, pago a cuenta de renta y el cronograma por último dígito del RUC.
9. **Cerrar el periodo** (bloqueo). Reabrir solo con permiso y registro.

### 9.2 Cierre anual
- **Inventario físico** general (doc 13 §12) y ajustes.
- Revisión de provisiones, deterioros, activos fijos.
- Ajustes de cierre, cálculo del **impuesto a la renta** (diferencias permanentes y temporales; impuesto diferido si aplica la norma contable elegida).
- Asientos de **cierre** y de **apertura** del nuevo ejercicio.
- **Estados financieros**: situación financiera, resultados (por naturaleza y por función), cambios en el patrimonio, flujos de efectivo y notas.
- Declaración jurada anual de renta.

### 9.3 Calendario tributario
Las fechas de vencimiento mensuales de SUNAT dependen del **último dígito del RUC**. Guardar el cronograma anual como dato y alertar las obligaciones del mes: IGV-renta mensual, detracciones, retenciones (si aplica), libros electrónicos, SIRE.

---

## 10. Libros contables

Según las fuentes consultadas para el **Régimen MYPE Tributario** (validar el detalle vigente con el contador):

| Ingresos netos anuales | Libros |
|------------------------|--------|
| Hasta 300 UIT (S/ 1 650 000 en 2026) | Registro de Ventas, Registro de Compras, **Libro Diario de formato simplificado** |
| Más de 300 hasta 500 UIT | Lo anterior + **Libro Mayor**; electrónicos obligatorios |
| Más de 500 hasta 1 700 UIT | Contabilidad completa (como el Régimen General: Diario, Mayor, Inventarios y Balances, Caja y Bancos, Inventario Permanente, Activos Fijos, etc.) |

Registros de compras y ventas → **SIRE** (docs 14 §11 y 15 §9.4). Libros contables → **PLE**.

Diseño: el sistema guarda en asientos y documentos **todos** los campos que piden los formatos de los libros electrónicos (CUO, correlativo, cuenta, glosa, tercero, comprobante, fechas), para que generar cada libro sea un **reporte**, no un trabajo manual. Empezar con lo que se exige al inicio (probablemente diario simplificado) y crecer.

> **Implementación (fase B, 2026-12-24).** `GET /accounting/exports/ple/diario?period=` (formato **5.1**) y `…/ple/mayor` (**6.1**) generan el TXT del PLE desde las líneas contabilizadas del mes (con la apertura en enero y el cierre en diciembre): campos separados por `|`, fechas `dd/mm/aaaa`, correlativo `A`/`M`/`C` + línea, comprobante `00` cuando no hay, glosa sin `|` ni saltos (200 caracteres) y, en el mayor, el dato estructurado `050100&periodo&CUO&correlativo` que enlaza con el diario. El nombre del archivo sale del RUC de la empresa (`LE` + RUC + `AAAAMM00` + libro + `00` + con información + `111`). ⚠️ Validar con el validador del PLE y el contador antes de presentar (unidad de operación vacía, glosa referencial, codificación ANSI); faltan el diario simplificado (5.2), Caja y Bancos, Inventarios y Balances y el Registro de Activos Fijos.

---

## 11. Reportes contables

| Reporte | Uso |
|---------|-----|
| Libro diario | Todos los asientos del periodo |
| Libro mayor | Movimientos y saldo por cuenta |
| **Balance de comprobación** | Sumas y saldos por cuenta; base de los estados financieros |
| Análisis de cuenta | Detalle por tercero/documento (ej. cuenta 42 por proveedor) |
| Estado de situación financiera | Activo, pasivo, patrimonio |
| Estado de resultados | Por naturaleza y por función |
| Flujo de efectivo | Método directo (desde tesorería) |
| Resumen tributario mensual | IGV, renta, detracciones, retenciones, percepciones |
| Conciliación auxiliares vs mayor | Control de cuadre |

Los estados financieros se arman con un **mapeo de cuentas a rubros** (configurable).

> **Implementación (fase B, 2026-12-24).** Libro mayor `GET /accounting/ledger?accountCode&period` (la cuenta con sus subcuentas: saldo anterior, movimientos paginados con saldo corrido y saldo final); análisis de cuenta `GET /accounting/account-analysis?accountCode&date` (saldo por tercero y comprobante a una fecha del ejercicio; solo lo que tiene saldo). Estados `GET /accounting/financial-statements/:statement?period` (`balance_sheet`, `income_nature`, `income_function`; acumulados del ejercicio hasta el mes) con el **mapeo editable** `GET`/`PUT /accounting/statement-definitions/:statement` (rubros con padre, orden y signo; cada cuenta mapeada vale con sus subcuentas y va al mapeo más específico; un rubro suma cuentas o rubros hijos; los rubros **ocultos** guardan lo que no se presenta —la 79 por naturaleza, los gastos por naturaleza en el estado por función—; se reemplaza entera y se audita). El estado informa las cuentas con saldo sin mapeo y la situación financiera debe dar total 0 (el resultado del ejercicio va en el patrimonio hasta el cierre anual). Semilla `05_financial_statements.sql` con una propuesta sobre el PCGE (⚠️ validar con el contador). Pendientes: flujo de efectivo, cambios en el patrimonio, conciliación de auxiliares contra el mayor, resumen tributario, asiento de destino (79/9x) y cierre anual con sus asientos de cierre y apertura.

---

## 12. Controles internos

- Partida doble validada en la BD; asientos contabilizados inmutables; extornos en lugar de ediciones.
- **Periodos cerrados** bloqueados; reapertura solo `admin`, con registro.
- Asientos manuales con **aprobación** por alguien distinto de quien los crea.
- **Cuentas puente** (por identificar, transitorias) deben quedar en **cero** al cierre.
- Cuadre automático **auxiliares = mayor** cada cierre.
- Auditoría completa (`audit_log`).
- Numeración correlativa sin huecos por periodo y diario.

---

## 13. Fuera de alcance

- **Planilla** (remuneraciones, PLAME, T-Registro, CTS, gratificaciones): usar un sistema o servicio de planillas e **importar** el asiento resumen mensual.
- Consolidación de varias empresas, presupuestos complejos, contabilidad de costos de producción.

---

## 14. Modelo de datos (erp_db, módulo `accounting`)

| Tabla | Contenido clave |
|-------|-----------------|
| `fiscal_years` | Año, estado |
| `accounting_periods` | Año, mes, estado (`open`/`closed`), cerrado por/cuándo; bloqueo por módulo opcional |
| `chart_of_accounts` | Código (único), nombre, nivel, padre, naturaleza, tipo, imputable, exige tercero/documento/centro de costo, monetaria, activa |
| `cost_centers` | Centros de costo / destinos, con cuenta de destino (elemento 9) |
| `journals` | Diarios (ventas, compras, caja-bancos, inventarios, general, apertura, cierre) y su numeración |
| `journal_entries` | Número/CUO (**único** por periodo y diario), fecha, periodo, diario, glosa, documento de origen, estado, extorno de, creado/aprobado por |
| `journal_entry_lines` | Cuenta, debe, haber (céntimos), moneda, monto en moneda original, tipo de cambio, tercero, comprobante, centro de costo, vencimiento, glosa |
| `posting_rules`, `posting_rule_lines` | Evento/documento, condiciones por dimensión, cuenta, origen del monto, debe/haber, vigencia |
| `account_determinations` | Tabla de selección de cuentas por dimensión (categoría de producto → cuenta 70xx, categoría de gasto → 6xxx, cuenta bancaria → 10xx…) |
| `fixed_assets`, `fixed_asset_categories`, `depreciation_schedules`, `fixed_asset_disposals` | Activos fijos |
| `fx_revaluations` | Diferencias de cambio de cierre |
| `tax_calendar` | Vencimientos por periodo según el último dígito del RUC |
| `tax_settlements` | Liquidación mensual de IGV y pagos a cuenta (borrador para el contador) |
| `financial_statement_lines`, `account_statement_mappings` | Rubros de los estados financieros |
| `closing_checklists` | Estado de cada paso del cierre mensual/anual |

Restricción: un trigger o validación transaccional garantiza que un asiento `posted` cuadra (Σ debe = Σ haber) y que su periodo está abierto.

---

## 15. Decisiones (tomadas 2026-11-29)

| # | Tema | Decisión |
|---|------|---------------|
| 1 | Alcance | **Fase A**: asientos automáticos desde los módulos + exportación al sistema del contador. **Fase B**: libro mayor, estados financieros y libros electrónicos dentro del ERP. Esto **reemplaza** la decisión 8 del doc 14 ("sin módulo contable") |
| 2 | Plan de cuentas | PCGE 2019 cargado como semilla; subcuentas propias definidas con el contador |
| 3 | Reglas de contabilización | Como configuración editable por el contador, no en el código |
| 4 | Reconocimiento de ingresos e-commerce | Soportar A (al emitir) y B (a la entrega); empezar con la que elija el contador |
| 5 | Culqi | Cuenta por cobrar propia para Culqi; comisiones a gasto con su IGV |
| 6 | Moneda | PEN funcional; USD con tipo de cambio SBS diario y revaluación mensual automática |
| 7 | Correcciones | Solo por extorno; nunca editar asientos contabilizados |
| 8 | Periodos | Cierre mensual con lista de verificación y bloqueo |
| 9 | Planilla | Fuera del ERP; importar el asiento resumen |
| 10 | Régimen tributario y norma contable | Decidir con el contador (probable RMT y NIIF para PYMES) antes de la fase A |

> **Implementado (fase 4, contabilidad fase A en el `accounting` del ERP; detalle en `back-erp/CLAUDE.md` «Contabilidad»):** generador de asientos **por consulta** (Vercel Cron diario y `POST /accounting/generation`) que recorre los documentos listos de los módulos — comprobantes de venta y notas de crédito (ingreso **al emitir**, opción A del §6), documentos de inventario (costo de venta, devoluciones, compras, saldo inicial y ajustes), facturas de proveedor (con destino del elemento 9), pagos a proveedores con diferencia de cambio, depósitos de detracción, liquidaciones de Culqi depositadas (comisión con su IGV y contracargos) y conceptos del extracto (comisiones, ITF, intereses) — y aplica las **reglas de contabilización** (`posting_rules`) con **determinación de cuentas** por dimensiones (`account_determinations`), ambas editables por el contador con validación y auditoría. Un asiento automático por documento (índice único parcial); lo que falla queda en `posting_issues` con el motivo (aviso al personal) y lo que espera un paso previo se lista como pendiente. Correcciones solo por **extorno** (manual con motivo, o automático si el documento deja de valer: factura anulada, pago fallido, conciliación deshecha); extornado un asiento automático, la siguiente corrida lo vuelve a generar con la configuración vigente. **Cierre mensual**: corre el generador y exige cero pendientes y cero en espera del mes; la BD rechaza asientos en un periodo cerrado; reabrir es solo de `admin` con motivo. Para el contador: balance de comprobación del mes y **libro diario en CSV** (con CUO, tercero, comprobante, moneda original y tipo de cambio). Semilla del PCGE con subcuentas propias, determinaciones y 12 reglas (`04_accounting.sql`, ⚠️ a validar con el contador).
>
> **Implementado (cierre de la fase A):** **asientos manuales** (`manual_journal_entries`, `AM-000001`): ajustes, **saldos de apertura** (diario APE, periodo 0, fecha 1 de enero) y **resumen de planilla**, registrados por JSON o desde una **plantilla CSV** (cuenta, debe, haber, moneda, monto y tipo en dólares, tercero, comprobante, centro de costo, glosa). Se validan con la partida doble y lo que cada cuenta exige; nacen en borrador y **otra persona los aprueba** (motor de aprobaciones, tipo `manual_journal_entry`; sin política no se contabilizan); al aprobarse se contabilizan con quien los registró como autor y quien aprobó como responsable; rechazados vuelven a borrador con el motivo; si el periodo está cerrado quedan aprobados y se reintentan al reabrirlo. **Diferencia de cambio de cierre** (§7): por mes terminado y abierto, los saldos en dólares de las cuentas monetarias (por cuenta y tercero) se llevan al tipo **SBS** de cierre (SUNAT si falta, hasta 10 días antes), activos a **compra** y pasivos a **venta**, con un asiento a 776/676 (determinaciones `fx_revaluation_gain`/`fx_revaluation_loss`) y el detalle en `fx_revaluations`; es incremental (repetirla no duplica). **Lista de verificación del cierre** (§9.1 y §12), calculada al consultarla y guardada al cerrar: bloquean los documentos con error o en espera, los asientos manuales del mes sin contabilizar y los saldos en dólares sin revaluar; son advertencias (se aceptan con una explicación de al menos 10 caracteres) los cierres diarios de ventas abiertos, las conciliaciones bancarias atrasadas, la cuenta 20 distinta de la valorización del inventario (más de S/ 1) y las **cuentas puente** (`is_bridge`: 1031 y 16822) con saldo.
>
> **Límites conocidos:** una comisión bancaria incluida en la partida de un pago no se contabiliza aparte; si una línea del extracto se concilia de nuevo con otros conceptos antes de que corra el generador, no se detecta el cambio; más de 2 000 documentos fallidos de un mismo tipo pueden ocupar toda una corrida; las líneas en dólares sin tipo de cambio SUNAT del día esperan (y bloquean el cierre); las devoluciones al proveedor (`supplier_return`) no tienen regla todavía; la lista de cierre aún no cuadra los **auxiliares con el mayor** (cuentas por cobrar y por pagar a una fecha) ni la propuesta del SIRE, y no revisa la liquidación del IGV ni los asientos de destino. **Pendiente:** opción B de ingresos (a la entrega), activos fijos y depreciación, cierre anual (asientos de cierre y apertura automáticos) y la carga de saldos de apertura por tercero desde `imports`. **Fase B:** mayor, estados financieros y libros electrónicos (PLE).

## Fuentes consultadas (noviembre 2026)

- gob.pe — [Plan Contable General Empresarial 2019](https://cdn.www.gob.pe/uploads/document/file/315820/PCGE_2019.pdf)
- SUNAT Emprender — [Libros y registros contables obligatorios](https://emprender.sunat.gob.pe/comprobantes-libros/registros-libros-electronicos/libros-registros-contables-obligatorios)
- SUNAT Emprender — [Registros y libros electrónicos](https://emprender.sunat.gob.pe/comprobantes-libros/registros-y-libros-electronicos)
- Trámites Perú — [Régimen MYPE Tributario](https://tramitesperu.com/sunat/regimen-mype/)
- Perú Gestiona — [Contabilidad para MYPE 2026](https://perugestiona.pe/emprendimiento/contabilidad-mype/)
- Modelo.pe — [Régimen MYPE Tributario 2026: tasas y límites](https://modelo.pe/blog/regimen-mype-tributario-rmt-2026-tasas-limites/)
- El Comercio — [UIT 2026 sube a S/ 5 500](https://elcomercio.pe/economia/peru/uit-2026-sube-a-s-5500-como-impactara-el-nuevo-valor-en-impuestos-multas-y-retiros-de-las-afp-mef-noticia/)
- EY Perú — [Nuevo valor de la UIT 2026](https://www.ey.com/es_pe/insights/tax/nuevo-valor-uit-como-impacta)
- SUNAT — [Reglamento de la Ley del Impuesto a la Renta, capítulo IX](https://www.sunat.gob.pe/legislacion/renta/regla/cap9.pdf)
- SUNAT — [Informe 008-2018 sobre diferencia de cambio](https://www.sunat.gob.pe/legislacion/oficios/2018/informe-oficios/i008-2018-7T0000.pdf)
- MEF — [Aplicación de los tipos de cambio para efectos contables y tributarios](https://www.mef.gob.pe/en/documentacion-sp-9701/388-contabilidad-publica/documentacion/1846-aplicacion-de-los-tipos-de-cambio-para-efectos-contables-y-tributarios)
