# 10 — Perú: requisitos legales y tributarios

> ⚠️ Este documento resume la investigación hecha en noviembre de 2026 para **diseñar el sistema**. **No es asesoría legal ni tributaria.** Validar con un abogado (consumidor y datos personales) y un contador (IGV y comprobantes) antes de salir a producción. Las fuentes están al final.

---

## 1. Impuestos: IGV

### 1.1 Reglas de diseño
- Tasa general **18 %** (16 % IGV + 2 % IPM). Guardarla como **configuración con vigencia**, nunca fija en el código.
- Al consumidor se le muestra el **precio final con impuestos incluidos**.
- Cada SKU tiene una **categoría tributaria** (`taxCategory`): gravado (por defecto), exonerado, inafecto. Algunos productos pueden no estar gravados.
- Por línea se guarda: **valor unitario** (sin IGV), **precio unitario** (con IGV), base imponible, IGV, total. Así se arma el comprobante sin recalcular.

### 1.2 Cálculo desde precio con IGV
```
precio con IGV (línea, después de descuentos) = 118.00
base imponible = 118.00 / 1.18 = 100.00
IGV            = 118.00 − 100.00 = 18.00
```
- Calcular **por línea**, redondear a céntimos y sumar. El total del comprobante = suma de líneas.
- Las validaciones de SUNAT toleran diferencias mínimas de redondeo; el **proveedor PSE** valida el documento antes de enviarlo. Usar el mismo método de redondeo en todo el sistema y probarlo con tests contra los ejemplos del PSE elegido.

### 1.3 Descuentos en el comprobante
- Los descuentos de promociones **reducen la base imponible** cuando se otorgan en el mismo comprobante.
- Se pueden expresar **por ítem** o **globales**; los catálogos de SUNAT tienen códigos para cada caso. Como el sistema ya **prorratea** todo a las líneas (doc 03), lo natural es emitir **descuentos por ítem**.

### 1.4 Regalos, bonificaciones y 2x1 — consultar con el contador
- El Reglamento de la Ley del IGV establece que **no se consideran venta** las entregas de bienes como **bonificaciones** a clientes sobre ventas realizadas, si cumplen condiciones: que **consten en el comprobante de pago**, que tengan **carácter general** y que respondan a las **costumbres de la plaza**.
- Las entregas gratuitas que no califican como bonificación pueden considerarse **retiro de bienes** (gravado).
- Los comprobantes electrónicos tienen códigos para operaciones **gratuitas** / bonificaciones y la leyenda **"TRANSFERENCIA GRATUITA"**, con un **valor referencial**.

Implicancias para el sistema:
| Mecánica | Recomendación de registro | A validar |
|----------|---------------------------|-----------|
| **Regalo con compra** | Línea con `isGift = true`, precio 0, `referenceUnitPrice` (valor referencial), tipo de operación configurable | ¿Bonificación o transferencia gratuita gravada? |
| **2x1 / 3x2 / NxM** | Descuento prorrateado entre las unidades del grupo (doc 03 §7.2) → todas las líneas son ventas con descuento | Confirmar que es aceptable frente a registrar la unidad como bonificación |
| **Envío gratis** | Envío a S/ 0 o descuento sobre el envío | Si el envío va en el comprobante como servicio |
| **Gift card** | Emisión sin comprobante de venta de bien; comprobante al canjear | Tratamiento exacto |
| **Puntos** | Canje como medio de pago o descuento | Tratamiento exacto |

El modelo de datos debe soportar **ambas** opciones (descuento o gratuito) por configuración de la promoción, para no rehacer tablas según lo que diga el contador.

**Cómo emite hoy `billing` (2026-12-16; ⚠️ validar con el contador):**
- **Regalo** (`isGift` y total 0): línea gratuita con afectación **15** (gravado — retiro por premio), **21** (exonerado) o **31** (inafecto) según la categoría tributaria del producto, valor referencial = `referenceUnitPrice` (o el precio unitario) sin IGV; suma en «operaciones gratuitas» y no en el total.
- **2x1 / descuentos**: cada línea es una venta con su descuento por línea (valor de venta − base imponible).
- **Envío** con costo: línea de **servicio** (`ZZ`, sin SKU, «Servicio de envío: <método>»), gravada con el IGV que calculó la tienda. Envío gratis = no hay línea.

## 2. Comprobantes electrónicos (SUNAT)

| Comprobante | Para quién | Serie típica |
|-------------|------------|--------------|
| **Boleta de venta** | Consumidor final (DNI, CE, pasaporte) | `B001` |
| **Factura** | Empresa o persona con **RUC** (deduce crédito fiscal) | `F001` |
| **Nota de crédito** | Anula o reduce un comprobante (devolución, descuento posterior, error); motivos usados en doc 15 §5.4 | Misma letra que el original (`BC01`/`FC01` u otra según el PSE) |
| **Nota de débito** | Aumenta un comprobante (poco usada en e-commerce) | |
| **Guía de remisión** | Traslado de bienes | Normalmente la gestiona el courier/transportista |

Reglas de diseño:
- Se emiten mediante un **PSE/OSE** (proveedor pendiente de elegir) detrás del puerto `ElectronicInvoicing`.
- **Serie + correlativo** únicos y sin huecos por serie: asignación transaccional en el ERP.
- Un comprobante emitido **no se modifica ni se borra**: se corrige con nota de crédito.
- Estados: `draft` (armándose) → `queued` (numerado, por enviar) → `sent` (el PSE lo recibió, esperando a SUNAT) → `accepted` / `observed` / `rejected` → `voided` (vía nota de crédito / comunicación de baja según el caso). Un `rejected` no existe para SUNAT: el pedido puede volver a emitirse con otro correlativo.
- El cliente debe recibir el comprobante (PDF + acceso al XML) → evento `InvoiceIssued` → email (doc 09).
- Conservar comprobantes y registros durante el plazo de prescripción tributaria (validar con el contador).
- Los plazos de envío a SUNAT (individual, resumen diario de boletas, etc.) los gestiona el PSE; el sistema debe guardar el estado y reintentar.

## 3. Protección al consumidor (Ley 29571 — Código de Protección y Defensa del Consumidor)

### 3.1 Información obligatoria en la tienda
- Identidad del proveedor: **razón social, RUC, dirección**, medios de contacto.
- **Precio final** con impuestos y costos adicionales (envío) antes de pagar.
- Características del producto, condiciones de la oferta, plazos de entrega.
- **Términos y condiciones**, **política de cambios y devoluciones**, **política de privacidad**.
- Enlace visible al **Libro de Reclamaciones**.

### 3.2 Idoneidad y garantías
El producto debe corresponder a lo ofrecido. Ante falta de idoneidad, el consumidor puede pedir **reparación, reposición o devolución**. Garantías legal, explícita e implícita (doc 06).

### 3.3 Libro de Reclamaciones virtual
- Obligatorio para comercio electrónico con **enlace permanente, visible y accesible** (Indecopi; la Ley 32495 de noviembre de 2025 lo reforzó para plataformas digitales).
- Respuesta en **15 días hábiles improrrogables** (DS 101-2022-PCM).
- Copia inmediata al consumidor; **sin requisitos indebidos** (no exigir cuenta ni número de pedido).
- Detalle operativo en doc 06 §6.

### 3.4 Patrones oscuros — DL 1729 (vigente desde el 13 de febrero de 2026)
El DL 1729 modificó el Código para el comercio electrónico: califica como **método comercial coercitivo** las prácticas que **limitan, distorsionan o manipulan la elección** del consumidor (art. 56.1 literal h), exige mecanismos de reclamo accesibles y operativos, y alcanza también a proveedores no domiciliados. Sanciones de hasta 450 UIT.

Lista de prácticas a **prohibir en el diseño**:
| Patrón | Ejemplo prohibido | Alternativa correcta |
|--------|------------------|---------------------|
| Preselección | Seguro, garantía extendida o donación marcados por defecto | Casillas desmarcadas |
| Costos ocultos (*drip pricing*) | Envío o comisión revelados en el último paso | Total visible desde el carrito |
| Urgencia falsa | "Oferta termina en 10:00" que se reinicia | Contadores solo con fechas reales |
| Escasez falsa | "Solo quedan 2" inventado | Mostrar stock real o nada |
| Vergüenza para rechazar (*confirmshaming*) | "No, prefiero pagar más" | Opciones neutrales |
| Trampa de salida (*roach motel*) | Fácil suscribirse, difícil darse de baja / eliminar cuenta | Baja en 1 clic |
| Registro forzado | Obligar a crear cuenta para comprar o reclamar | Compra como invitado; reclamo sin cuenta |
| Insistencia (*nagging*) | Pop-ups repetidos tras rechazar | Respetar la decisión |
| Publicidad disfrazada | Anuncios con apariencia de reseña o contenido | Etiquetar contenido patrocinado |
| Reseñas manipuladas | Ocultar negativas, reseñas falsas | Moderación con guía pública (doc 07) |

## 4. Promociones y publicidad (DL 1044 — Represión de la Competencia Desleal)

- **Cada anuncio** de una promoción de ventas debe indicar claramente su **duración** y la **cantidad mínima de unidades disponibles** (art. 17.3 f). "Hasta agotar stock" solo es válido si se indica cuántas unidades hay.
- Indecopi insiste en que las promociones sean **excepcionales y temporales**, con precio final con impuestos. Multas reportadas de hasta 700 UIT.
- **Precio tachado**: debe ser un precio realmente cobrado antes. Guardar el historial de precios (doc 01) como prueba.
- **Sorteos y concursos**: tienen reglas propias (bases, autorizaciones). Fuera del alcance del MVP.

Campos obligatorios en promociones publicitadas: `startsAt`, `endsAt`, `minimumUnitsAvailable`, términos versionados (doc 03 §10).

## 5. Datos personales y comunicaciones comerciales

| Norma | Qué exige (resumen) |
|-------|---------------------|
| **Ley 29733** — Protección de Datos Personales | Consentimiento informado, finalidad, derechos ARCO, seguridad, transferencias |
| **DS 016-2024-JUS** — nuevo Reglamento (en vigor desde fines de marzo de 2025) | Reemplazó el reglamento anterior; regula consentimiento para comunicaciones comerciales, entre otros |
| **Ley 32323** (mayo 2025) — modifica el Código del Consumidor | Prohíbe publicidad (llamadas, mensajes, **correos masivos**) sin consentimiento expreso |

Implicancias de diseño en docs 08 §2 y 09 §1: consentimientos como eventos versionados, marketing opcional y desmarcado, baja en 1 clic, ARCO, anonimización, informar transferencias internacionales (servidores fuera de Perú).

## 6. Datos de referencia peruanos (tablas maestras)

| Dato | Uso |
|------|-----|
| **Ubigeo INEI** (departamento/provincia/distrito) | Direcciones, zonas de envío |
| Tipos de documento de identidad (catálogo SUNAT) | DNI, CE, RUC, pasaporte |
| Catálogos SUNAT (tipos de comprobante, afectación del IGV, unidades de medida, leyendas, cargos/descuentos) | Emisión de comprobantes |
| **Feriados nacionales** | Fechas de entrega, plazo de 15 días hábiles de reclamos |
| Validador de RUC (dígito verificador) y DNI | Value objects en `packages/peru` |

## 7. Lista de verificación antes de vender

- [ ] Política de privacidad, T&C y política de devoluciones revisadas por abogado
- [ ] Libro de Reclamaciones virtual operativo con correlativo, constancia por email y control de plazos
- [ ] Datos de la empresa (razón social, RUC, dirección) visibles
- [ ] Precios finales con IGV y costos de envío visibles antes de pagar
- [ ] Promociones con duración y unidades mínimas en cada anuncio
- [ ] Consentimientos separados y desmarcados; baja en 1 clic
- [ ] Proveedor PSE/OSE contratado y probado en su entorno de pruebas; series autorizadas
- [ ] Tratamiento de regalos, 2x1, gift cards y puntos validado con el contador
- [ ] Revisión de patrones oscuros en todo el flujo de compra
- [ ] Plan Pro de Vercel (uso comercial)

## Fuentes consultadas (noviembre 2026)

- Indecopi — [Comercios electrónicos también están obligados a contar con Libro de Reclamaciones activo y visible](https://www.gob.pe/institucion/indecopi/noticias/1286430-comercios-electronicos-tambien-estan-obligados-a-contar-con-libro-de-reclamaciones-activo-y-visible)
- Indecopi — [Herramienta gratuita para generar el Libro de Reclamaciones](https://www.gob.pe/institucion/indecopi/noticias/1296574-los-emprendedores-ya-pueden-generar-su-libro-de-reclamaciones-de-manera-rapida-y-sencilla-sin-costo-alguno)
- Kom.pe — [Libro de reclamaciones virtual obligatorio para e-commerce (Ley 32495)](https://kom.pe/libro-reclamaciones-virtual-obligatorio-ecommerce-ley-32495/)
- LP Derecho — [Indecopi sanciona requisitos indebidos en libro de reclamaciones virtual (Res. 0187-2025)](https://lpderecho.pe/indecopi-sanciona-wong-requisitos-indebidos-libro-reclamaciones-virtual-res-final-0187-2025-cc2/)
- EY Perú — [Decreto Legislativo 1729 y la atención de reclamos en e-commerce](https://www.ey.com/es_pe/technical/tax-alert/decreto-legislativo-1729-practicas-reclamos-ecommerce)
- CMS — [Nuevas disposiciones sobre atención de reclamos y métodos comerciales coercitivos en el comercio digital](https://cms.law/en/per/publication/publican-nuevas-disposiciones-sobre-la-atencion-de-reclamos-y-metodos-comerciales-coercitivos-en-el-comercio-digital)
- LexLatin — [DL 1729: dark patterns e Indecopi](https://lexlatin.com/entrevistas/decreto-legislativo-1729-codigo-consumidor-dark-patterns-indecopi-comercio-electronico)
- El Peruano — [Por primera vez el Código del Consumidor introduce cambios para un comercio electrónico sin abusos](https://www.elperuano.pe/noticia/289089-por-primera-vez-el-codigo-del-consumidor-introduce-cambios-para-un-comercio-electronico-sin-abusos-informate)
- LP Derecho — [Código de Protección y Defensa del Consumidor (Ley 29571)](https://lpderecho.pe/codigo-de-proteccion-y-defensa-del-consumidor-ley-29571/)
- Andina — [Empresas pueden ser multadas hasta 700 UIT por promociones engañosas](https://andina.pe/agencia/noticia-dia-del-padre-empresas-pueden-ser-multadas-hasta-700-uit-promociones-enganosas-1033450.aspx)
- LP Derecho — [Resolución 0042-2024/SDC sobre oferta de productos y stock](https://lpderecho.pe/competencia-desleal-empresa-pagina-web-oferta-productos-stock-resolucion-0042-2024-sdc-indecopi)
- El Peruano — [Cómo comunicar promociones y sorteos para evitar reclamos](https://www.elperuano.pe/noticia/231360-tienes-un-emprendimiento-conoce-como-comunicar-promociones-y-sorteos-para-evitar-reclamos)
- SUNAT — [Informe N.° 062-2015-SUNAT/5D0000 (bonificaciones y retiro de bienes)](https://www.sunat.gob.pe/legislacion/oficios/2015/informe-oficios/i062-2015.pdf)
- B&B Consultores — [Cuando la SUNAT no acepta los descuentos y/o bonificaciones](https://bybconsultores.pe/impuesto-general-a-las-ventas/descuentos-bonificaciones/sunat-descuentos-bonificaciones-tributacion/)
- SUNAT — [Anexos de comprobantes electrónicos (catálogos)](https://www.sunat.gob.pe/legislacion/superin/2017/anexosI-II-III-IV-318-2017.pdf)
- CMS — [Nuevo Reglamento de la Ley de Protección de Datos Personales](https://cms.law/en/per/publication/aprueban-nuevo-reglamento-de-la-ley-de-proteccion-de-datos-personales)
- Congreso — [DS 016-2024-JUS](https://www.congreso.gob.pe/Docs/DGP/DIDP/files/ds_016-2024-jus.pdf)
- El Peruano — [Ley 32323 prohíbe publicidad sin consentimiento expreso](https://elperuano.pe/noticia/273332-protege-tus-datos-ley-no-32323-prohibe-publicidad-sin-tu-consentimiento-expreso)
- vLex — [Nueva prohibición de spam en Perú](https://vlex.com/vid/nueva-prohibicion-spam-peru-1105679972)
- Modelo.pe — [Derecho de arrepentimiento y devolución en compras online en Perú](https://modelo.pe/blog/derecho-de-arrepentimiento-devolucion-de-compra-online-peru/)
