-- ════════════════════════════════════════════════════════════════════════════
-- ecommerce_db — datos de referencia y configuración inicial. IDEMPOTENTE.
-- Los textos legales se crean SIN versiones: el contenido lo redacta el abogado.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Feriados nacionales de Perú (verificar cada año) ───────────────────────
INSERT INTO holidays (date, name) VALUES
  ('2026-01-01', 'Año Nuevo'),
  ('2026-04-02', 'Jueves Santo'),
  ('2026-04-03', 'Viernes Santo'),
  ('2026-05-01', 'Día del Trabajo'),
  ('2026-06-07', 'Batalla de Arica y Día de la Bandera'),
  ('2026-06-29', 'San Pedro y San Pablo'),
  ('2026-07-23', 'Día de la Fuerza Aérea del Perú'),
  ('2026-07-28', 'Fiestas Patrias'),
  ('2026-07-29', 'Fiestas Patrias'),
  ('2026-08-06', 'Batalla de Junín'),
  ('2026-08-30', 'Santa Rosa de Lima'),
  ('2026-10-08', 'Combate de Angamos'),
  ('2026-11-01', 'Día de Todos los Santos'),
  ('2026-12-08', 'Inmaculada Concepción'),
  ('2026-12-09', 'Batalla de Ayacucho'),
  ('2026-12-25', 'Navidad'),
  ('2027-01-01', 'Año Nuevo'),
  ('2027-03-25', 'Jueves Santo'),
  ('2027-03-26', 'Viernes Santo'),
  ('2027-05-01', 'Día del Trabajo'),
  ('2027-06-07', 'Batalla de Arica y Día de la Bandera'),
  ('2027-06-29', 'San Pedro y San Pablo'),
  ('2027-07-23', 'Día de la Fuerza Aérea del Perú'),
  ('2027-07-28', 'Fiestas Patrias'),
  ('2027-07-29', 'Fiestas Patrias'),
  ('2027-08-06', 'Batalla de Junín'),
  ('2027-08-30', 'Santa Rosa de Lima'),
  ('2027-10-08', 'Combate de Angamos'),
  ('2027-11-01', 'Día de Todos los Santos'),
  ('2027-12-08', 'Inmaculada Concepción'),
  ('2027-12-09', 'Batalla de Ayacucho'),
  ('2027-12-25', 'Navidad')
ON CONFLICT (date) DO NOTHING;

-- ─── IGV vigente (hasta que el ERP lo envíe con SettingsChanged) ─────────────
-- Igual que tax_parameters.igv_rate de erp_db: IGV 16 % + IPM 2 %. source_version 0 para que
-- cualquier evento del ERP lo reemplace.
INSERT INTO synced_parameters (key, valid_from, value) VALUES
  ('igv_rate', '2011-03-01', '0.18'::jsonb)
ON CONFLICT (key, valid_from) DO NOTHING;

-- Plazos de la tienda: copia de la semilla del ERP hasta el primer SettingsChanged que los traiga
-- (source_version 0 = semilla; doc 17 §3.6). Sin fila, rigen los mismos valores por defecto.
INSERT INTO synced_parameters (key, valid_from, value) VALUES
  ('return_window_days', '2000-01-01', '30'::jsonb),
  ('pending_payment_expiry_minutes', '2000-01-01', '30'::jsonb)
ON CONFLICT (key, valid_from) DO NOTHING;

-- Políticas de aprobación de promociones: copia de la semilla del ERP (02_iam_approvals.sql) hasta
-- que llegue el primer ApprovalPoliciesChanged (source_version 0 = semilla; doc 17 §3.7).
INSERT INTO synced_parameters (key, valid_from, value) VALUES
  ('approval_policies.ecommerce_promotion', '2000-01-01',
   '[{"name": "Promoción con descuento > 30 %", "conditions": {"minDiscountPercent": 30}, "priority": 10, "validFrom": null, "validTo": null}]'::jsonb)
ON CONFLICT (key, valid_from) DO NOTHING;

-- ─── Motivos de devolución (doc 06 §3.2, decisión doc 12 §6) ────────────────
INSERT INTO return_reasons (code, name, store_pays_shipping, restockable, is_defect, sort_order) VALUES
  ('defective',          'Producto defectuoso',                         true,  false, true,  10),
  ('wrong_item',         'Producto equivocado o distinto a la descripción', true, true, false, 20),
  ('damaged_in_transit', 'Llegó dañado',                                true,  false, false, 30),
  ('size_fit',           'Talla / no me quedó',                         false, true,  false, 40),
  ('changed_mind',       'Cambié de opinión',                           false, true,  false, 50),
  ('late_delivery',      'Llegó tarde',                                 true,  true,  false, 60)
ON CONFLICT (code) DO NOTHING;

-- ─── Textos legales (sin versiones: las redacta y publica el abogado) ───────
INSERT INTO legal_documents (id, code, type, title) VALUES
  (gen_random_uuid(), 'terms',                'terms',                'Términos y condiciones'),
  (gen_random_uuid(), 'privacy',              'privacy',              'Política de privacidad'),
  (gen_random_uuid(), 'returns_policy',       'returns_policy',       'Política de cambios y devoluciones'),
  (gen_random_uuid(), 'shipping_policy',      'shipping_policy',      'Política de envíos'),
  (gen_random_uuid(), 'cookies',              'cookies',              'Política de cookies'),
  (gen_random_uuid(), 'complaints_book_info', 'complaints_book_info', 'Libro de Reclamaciones')
ON CONFLICT (code) DO NOTHING;

-- ─── Menús ──────────────────────────────────────────────────────────────────
INSERT INTO menus (id, code, name) VALUES
  (gen_random_uuid(), 'header', 'Menú principal'),
  (gen_random_uuid(), 'footer', 'Pie de página')
ON CONFLICT (code) DO NOTHING;

-- ─── Promedio bayesiano de reseñas (doc 07 §1.6) ────────────────────────────
INSERT INTO rating_settings (scope, mean_rating, confidence_weight)
VALUES ('global', 4.20, 10)
ON CONFLICT (scope) DO NOTHING;

-- ─── Encuesta NPS post-entrega (doc 07 §4) ──────────────────────────────────
INSERT INTO surveys (id, code, type, name, trigger, frequency_days, is_active)
VALUES (gen_random_uuid(), 'nps_post_delivery', 'nps', 'NPS después de la entrega', 'order.delivered+7d', 90, false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO survey_questions (id, survey_id, position, text, scale, is_required)
SELECT gen_random_uuid(), s.id, q.position, q.text, q.scale, q.is_required
FROM surveys s
CROSS JOIN (VALUES
  (1, 'Del 0 al 10, ¿qué tan probable es que nos recomiendes a un amigo o familiar?', '0-10', true),
  (2, '¿Cuál es la principal razón de tu puntaje?', 'text', false)
) AS q(position, text, scale, is_required)
WHERE s.code = 'nps_post_delivery'
ON CONFLICT (survey_id, position) DO NOTHING;

-- ─── Programa de puntos (inactivo hasta la fase 5) ──────────────────────────
INSERT INTO loyalty_programs (id, code, name, is_active, points_per_sol, cents_per_hundred_points, min_redeem_points, max_redeem_percent, expiration_months, pending_days)
VALUES (gen_random_uuid(), 'PUNTOS', 'Programa de puntos', false, 1, 100, 500, 50, 12, 30)
ON CONFLICT (code) DO NOTHING;

-- ─── Métodos de envío base (zonas y tarifas se configuran en el backoffice) ─
INSERT INTO shipping_methods (id, code, name, kind, preparation_days, requires_address, sort_order, is_active) VALUES
  (gen_random_uuid(), 'standard',      'Envío a domicilio',      'home_delivery', 1, true,  10, true),
  (gen_random_uuid(), 'express',       'Envío express (Lima)',   'express',       0, true,  20, false),
  (gen_random_uuid(), 'agency_pickup', 'Recojo en agencia',      'agency_pickup', 1, false, 30, false),
  (gen_random_uuid(), 'store_pickup',  'Recojo en tienda',       'store_pickup',  0, false, 40, false)
ON CONFLICT (code) DO NOTHING;

-- ─── Plantillas de notificación (el contenido se crea como versión) ─────────
INSERT INTO notification_templates (id, code, name, channel, category) VALUES
  (gen_random_uuid(), 'email_verification',     'Verificar email',                     'email', 'transactional'),
  (gen_random_uuid(), 'password_reset',         'Restablecer contraseña',              'email', 'transactional'),
  (gen_random_uuid(), 'security_alert',         'Cambio de email o contraseña',        'email', 'transactional'),
  (gen_random_uuid(), 'order_confirmation',     'Confirmación del pedido',             'email', 'transactional'),
  (gen_random_uuid(), 'payment_pending',        'Pago pendiente',                      'email', 'transactional'),
  (gen_random_uuid(), 'payment_failed',         'Pago rechazado',                      'email', 'transactional'),
  (gen_random_uuid(), 'order_cancelled',        'Pedido cancelado',                    'email', 'transactional'),
  (gen_random_uuid(), 'shipment_dispatched',    'Pedido enviado',                      'email', 'transactional'),
  (gen_random_uuid(), 'order_delivered',        'Pedido entregado',                    'email', 'transactional'),
  (gen_random_uuid(), 'ready_for_pickup',       'Listo para recoger',                  'email', 'transactional'),
  (gen_random_uuid(), 'invoice_issued',         'Comprobante electrónico',             'email', 'transactional'),
  (gen_random_uuid(), 'return_requested',       'Devolución solicitada',               'email', 'transactional'),
  (gen_random_uuid(), 'return_approved',        'Devolución aprobada',                 'email', 'transactional'),
  (gen_random_uuid(), 'return_inspected',       'Resultado de la inspección',          'email', 'transactional'),
  (gen_random_uuid(), 'return_rejected',        'Devolución rechazada',                'email', 'transactional'),
  (gen_random_uuid(), 'refund_completed',       'Reembolso emitido',                   'email', 'transactional'),
  (gen_random_uuid(), 'complaint_acknowledgment','Constancia del reclamo',             'email', 'transactional'),
  (gen_random_uuid(), 'complaint_response',     'Respuesta al reclamo',                'email', 'transactional'),
  (gen_random_uuid(), 'review_request',         'Solicitud de reseña',                 'email', 'transactional'),
  (gen_random_uuid(), 'question_answered',      'Respuesta a tu pregunta',             'email', 'transactional'),
  (gen_random_uuid(), 'nps_survey',             'Encuesta NPS',                        'email', 'transactional'),
  (gen_random_uuid(), 'back_in_stock',          'Volvió a stock (solicitado)',         'email', 'transactional'),
  (gen_random_uuid(), 'welcome',                'Bienvenida',                          'email', 'marketing'),
  (gen_random_uuid(), 'abandoned_cart_1',       'Carrito abandonado 1 h',              'email', 'marketing'),
  (gen_random_uuid(), 'abandoned_cart_2',       'Carrito abandonado 24 h',             'email', 'marketing'),
  (gen_random_uuid(), 'abandoned_cart_3',       'Carrito abandonado 72 h (cupón)',     'email', 'marketing'),
  (gen_random_uuid(), 'win_back',               'Recuperar cliente',                   'email', 'marketing'),
  (gen_random_uuid(), 'birthday',               'Cumpleaños',                          'email', 'marketing'),
  (gen_random_uuid(), 'post_purchase',          'Poscompra (venta cruzada)',           'email', 'marketing'),
  (gen_random_uuid(), 'price_drop',             'Bajó de precio (solicitado)',         'email', 'transactional'),
  (gen_random_uuid(), 'support_ticket_received','Recibimos tu consulta',               'email', 'transactional'),
  (gen_random_uuid(), 'support_reply',          'Respuesta a tu consulta',             'email', 'transactional')
ON CONFLICT (code) DO NOTHING;
