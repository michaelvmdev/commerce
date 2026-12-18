# 0005. Avisos al personal calculados en cada backend y resumen diario por correo desde el ERP

- Estado: propuesto
- Fecha: 2026-12-18
- Decisores: usuario (+ Claude como asistente)

## Contexto

Varios plazos y pendientes dependen de que alguien los vea a tiempo y hoy solo están en bandejas que hay que ir a mirar:

- hojas del Libro de Reclamaciones por vencer (15 días hábiles, Indecopi);
- solicitudes ARCO (Ley 29733);
- aprobaciones;
- comprobantes que el PSE no aceptó;
- pedidos sin stock;
- devoluciones por inspeccionar o reembolsar;
- contracargos;
- diferencias de la conciliación y del cierre diario;
- eventos del outbox estacionados.

Doc 09 §2 pide «email + panel» para el personal y doc 17 §3.14 una bandeja en el backoffice. El modelo de datos trae `staff_tasks` (tareas guardadas por usuario o rol).

Restricciones:

- El personal solo existe en el `iam` del ERP: la tienda no conoce sus correos ni sus roles, solo los permisos del JWT.
- Entre sistemas todo va por eventos (ADR 0003).
- En Vercel no hay procesos permanentes: solo Cron.

## Opciones consideradas

1. **Tareas guardadas** (`staff_tasks`), creadas por cada módulo al ocurrir algo y cerradas al resolverse.
   - Pros: historial y asignación.
   - Contras: cada módulo debe abrir y cerrar tareas en cada transición. Si se olvida un cierre, la bandeja miente. Las tareas de la tienda tendrían que viajar al ERP una por una.
2. **Avisos calculados al consultar**: cada backend arma sus avisos con consultas sobre el estado actual. El correo diario sale de cada backend.
   - Pros: siempre coincide con los datos.
   - Contras: la tienda no tiene a quién enviar el correo (no conoce al personal), salvo con listas de correos fijas en variables de entorno.
3. **Avisos calculados + foto diaria de la tienda al ERP + correo solo desde el ERP**.
   - La bandeja consulta en vivo cada backend y el BFF une las dos respuestas.
   - Una vez al día, la tienda publica la foto de sus avisos (`StaffAlertsReported@1`) por el outbox.
   - El ERP arma un correo por persona con sus avisos y los de la tienda, filtrados por los permisos de sus roles.

## Decisión

Elegimos la **opción 3**:

- **Reglas** declaradas en el dominio de cada módulo `alerts`: código, gravedad (`critical`/`warning`/`info`), permiso y título, cada una con su consulta en el adaptador. El tipo exige las dos, como en `retention`.
- Cada aviso trae el total, la fecha más antigua y hasta 5 ejemplos. Forma común en `packages/contracts` (`staffAlertSchema`, `staffAlertsFor`).
- **Bandeja**:
  - ERP: `GET /api/v1/staff-alerts`;
  - tienda: `GET /api/v1/backoffice/staff-alerts`.
  - Cada una filtra por los permisos del JWT. Las aprobaciones por decidir son personales (roles de la BD).
- **Resumen diario**:
  - Cron de la tienda a las 06:45 de Lima: `StaffAlertsReported@1`, con `version` en epoch ms.
  - Cron del ERP a las 07:00: un correo por usuario activo que tenga algún aviso `critical` o `warning`.
  - Clave de idempotencia por usuario y día en `staff_alert_digests`, y la misma clave en Resend.
  - Si la foto de la tienda tiene más de 26 h, los administradores (`erp:settings.manage`) reciben el aviso crítico `integration.store_report_missing`.
- **Correo en el ERP**: el mismo puerto `EmailSender` (Mailpit / Resend / log) que la tienda.
- Las hojas de reclamación se avisan **solo desde el ERP** (la gestión interna con responsable vive allí), para no duplicarlas.
- `staff_tasks` queda sin uso hasta que haga falta asignar tareas a mano.

## Consecuencias

- **Positivas:**
  - La bandeja nunca queda desfasada.
  - Agregar un aviso es una regla más una consulta.
  - La tienda no necesita conocer al personal.
  - El correo respeta los permisos y la separación de funciones del `iam`.
- **Negativas / deuda aceptada:**
  - No hay historial de avisos ni «marcar como leído».
  - Los avisos de la tienda en el correo tienen la antigüedad de su foto (≤ 1 h en condiciones normales).
  - Cada usuario se consulta aparte para sus aprobaciones (aceptable con poco personal).
  - El plan Hobby de Vercel limita los Cron, aunque estos son diarios.
- **Cuándo revisarla:** al necesitar asignar tareas a personas, avisos en tiempo real (push o WhatsApp) o preferencias de aviso por usuario; entonces usar `staff_tasks` o un módulo de notificaciones del personal.
