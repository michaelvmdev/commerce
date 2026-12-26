-- ════════════════════════════════════════════════════════════════════════════
-- erp_db — datos de referencia y configuración inicial. IDEMPOTENTE (se puede
-- ejecutar varias veces). Los ids de estas semillas son UUID v4 de PostgreSQL;
-- la aplicación genera UUID v7 para todo lo demás.
-- ⚠️ Montos, tasas y plazos tributarios: VALIDAR CON EL CONTADOR antes de usar.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Unidades de medida (catálogo SUNAT) ────────────────────────────────────
INSERT INTO units_of_measure (code, name, symbol) VALUES
  ('NIU', 'Unidad (bienes)', 'und'),
  ('ZZ',  'Unidad (servicios)', 'serv'),
  ('KGM', 'Kilogramo', 'kg'),
  ('GRM', 'Gramo', 'g'),
  ('LTR', 'Litro', 'L'),
  ('MLT', 'Mililitro', 'ml'),
  ('MTR', 'Metro', 'm'),
  ('BX',  'Caja', 'caja'),
  ('PK',  'Paquete', 'paq'),
  ('DZN', 'Docena', 'doc'),
  ('PR',  'Par', 'par'),
  ('SET', 'Juego', 'juego')
ON CONFLICT (code) DO NOTHING;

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

-- ─── Parámetros tributarios con vigencia (VALIDAR CON EL CONTADOR) ──────────
INSERT INTO tax_parameters (id, key, value, value_json, valid_from, valid_to, notes) VALUES
  (gen_random_uuid(), 'igv_rate',                    0.18,    NULL, '2011-03-01', NULL,         'IGV 16 % + IPM 2 %'),
  (gen_random_uuid(), 'uit',                         5350,    NULL, '2025-01-01', '2025-12-31', 'UIT 2025'),
  (gen_random_uuid(), 'uit',                         5500,    NULL, '2026-01-01', NULL,         'UIT 2026'),
  (gen_random_uuid(), 'bancarizacion_pen',           2000,    NULL, '2022-04-01', NULL,         'Pagos desde este monto por medios del sistema financiero'),
  (gen_random_uuid(), 'bancarizacion_usd',           500,     NULL, '2022-04-01', NULL,         'Idem en dólares'),
  (gen_random_uuid(), 'igv_withholding_rate',        0.03,    NULL, '2014-03-01', NULL,         'Retención IGV (si el cliente o la empresa es agente de retención)'),
  (gen_random_uuid(), 'igv_withholding_min_amount',  700,     NULL, '2014-03-01', NULL,         'Operaciones mayores a este monto'),
  (gen_random_uuid(), 'perception_general_rate',     0.02,    NULL, '2014-03-01', NULL,         'Percepción general de venta interna'),
  (gen_random_uuid(), 'detraction_min_amount',       700,     NULL, '2014-03-01', NULL,         'Monto mínimo general; ver detraction_types')
ON CONFLICT (key, valid_from) DO NOTHING;

-- ─── Políticas de negocio con vigencia (decisiones de docs 12–17) ───────────
INSERT INTO business_policies (id, key, value, valid_from, notes) VALUES
  (gen_random_uuid(), 'return_window_days',              '30',                                  '2026-01-01', 'Devoluciones: días desde la entrega'),
  (gen_random_uuid(), 'stock_reservation_minutes',       '15',                                  '2026-01-01', 'Reserva de red al iniciar el pago'),
  (gen_random_uuid(), 'invoice_match_tolerance',         '{"percent": 1, "amountCents": 100}',  '2026-01-01', 'Match de 3 vías por línea'),
  (gen_random_uuid(), 'purchase_order_admin_threshold',  '{"amountCents": 500000}',             '2026-01-01', 'OC >= S/ 5 000 la aprueba admin'),
  (gen_random_uuid(), 'complaint_response_business_days','15',                                  '2026-01-01', 'Libro de Reclamaciones'),
  (gen_random_uuid(), 'nps_min_days_between_surveys',    '90',                                  '2026-01-01', 'No re-encuestar antes'),
  (gen_random_uuid(), 'pending_payment_expiry_minutes',  '30',                                  '2026-01-01', 'Pedido sin pagar se cancela'),
  (gen_random_uuid(), 'dunning_default_policy',          '"DEFAULT"',                           '2026-01-01', 'Secuencia de cobranza B2B'),
  (gen_random_uuid(), 'credit_overdue_grace_days',       '0',                                   '2026-01-01', 'B2B: días de atraso tolerados antes de retener un pedido por crédito'),
  (gen_random_uuid(), 'psp_settlement_days',             '7',                                   '2026-01-01', 'Culqi: días para liquidar un cargo antes de alertar'),
  (gen_random_uuid(), 'psp_deposit_days',                '3',                                   '2026-01-01', 'Culqi: días entre la liquidación y el depósito'),
  (gen_random_uuid(), 'detraction_deposit_business_days','5',                                   '2026-01-01', 'Detracción (comprador): día hábil del mes siguiente a la anotación'),
  (gen_random_uuid(), 'support_business_hours',
     '{"mon": ["09:00", "18:00"], "tue": ["09:00", "18:00"], "wed": ["09:00", "18:00"], "thu": ["09:00", "18:00"], "fri": ["09:00", "18:00"], "sat": ["09:00", "13:00"]}',
     '2026-01-01', 'Soporte: horario de atención en hora de Lima (sin feriados), doc 21'),
  (gen_random_uuid(), 'support_sla_targets',
     '{"low": {"firstResponseMinutes": 960, "resolutionMinutes": 2700}, "normal": {"firstResponseMinutes": 480, "resolutionMinutes": 1620}, "high": {"firstResponseMinutes": 240, "resolutionMinutes": 960}, "urgent": {"firstResponseMinutes": 120, "resolutionMinutes": 480}}',
     '2026-01-01', 'Soporte: minutos hábiles de primera respuesta y resolución por prioridad, doc 21')
ON CONFLICT (key, valid_from) DO NOTHING;

-- ─── Tipos de detracción (SPOT, anexos 2 y 3; VALIDAR CON EL CONTADOR) ─────
-- Tasas vigentes desde la R.S. 071-2018/SUNAT. Mínimo general: más de S/ 700;
-- transporte de carga: desde S/ 400. El contador mantiene esta tabla.
INSERT INTO detraction_types (id, sunat_code, description, rate_percent, minimum_amount_cents, valid_from) VALUES
  (gen_random_uuid(), '012', 'Intermediación laboral y tercerización',          12, 70000, '2018-04-01'),
  (gen_random_uuid(), '019', 'Arrendamiento de bienes muebles',                 10, 70000, '2018-04-01'),
  (gen_random_uuid(), '020', 'Mantenimiento y reparación de bienes muebles',    12, 70000, '2018-04-01'),
  (gen_random_uuid(), '021', 'Movimiento de carga',                             10, 70000, '2018-04-01'),
  (gen_random_uuid(), '022', 'Otros servicios empresariales',                   12, 70000, '2018-04-01'),
  (gen_random_uuid(), '024', 'Comisión mercantil',                              10, 70000, '2018-04-01'),
  (gen_random_uuid(), '025', 'Fabricación de bienes por encargo',               10, 70000, '2018-04-01'),
  (gen_random_uuid(), '026', 'Servicio de transporte de personas',              10, 70000, '2018-04-01'),
  (gen_random_uuid(), '027', 'Servicio de transporte de bienes por vía terrestre', 4, 40000, '2018-04-01'),
  (gen_random_uuid(), '030', 'Contratos de construcción',                        4, 70000, '2018-04-01'),
  (gen_random_uuid(), '037', 'Demás servicios gravados con el IGV',             12, 70000, '2018-04-01')
ON CONFLICT (sunat_code, valid_from) DO NOTHING;

-- ─── Plan de cuentas: elementos y cuentas de 2 dígitos del PCGE (cabeceras) ─
-- El PCGE completo y las subcuentas imputables se cargan con el módulo imports
-- junto con el contador.
INSERT INTO accounts (code, name, level, element, nature, type, is_postable) VALUES
  ('10', 'Efectivo y equivalentes de efectivo',                                    1, 1, 'debit',  'asset',        false),
  ('12', 'Cuentas por cobrar comerciales – terceros',                              1, 1, 'debit',  'asset',        false),
  ('16', 'Cuentas por cobrar diversas – terceros',                                 1, 1, 'debit',  'asset',        false),
  ('20', 'Mercaderías',                                                            1, 2, 'debit',  'asset',        false),
  ('28', 'Existencias por recibir',                                                1, 2, 'debit',  'asset',        false),
  ('33', 'Propiedad, planta y equipo',                                             1, 3, 'debit',  'asset',        false),
  ('39', 'Depreciación, amortización y agotamiento acumulados',                    1, 3, 'credit', 'asset',        false),
  ('40', 'Tributos, contraprestaciones y aportes al sistema de pensiones y de salud por pagar', 1, 4, 'credit', 'liability', false),
  ('41', 'Remuneraciones y participaciones por pagar',                             1, 4, 'credit', 'liability',    false),
  ('42', 'Cuentas por pagar comerciales – terceros',                               1, 4, 'credit', 'liability',    false),
  ('46', 'Cuentas por pagar diversas – terceros',                                  1, 4, 'credit', 'liability',    false),
  ('50', 'Capital',                                                                1, 5, 'credit', 'equity',       false),
  ('59', 'Resultados acumulados',                                                  1, 5, 'credit', 'equity',       false),
  ('60', 'Compras',                                                                1, 6, 'debit',  'expense',      false),
  ('61', 'Variación de existencias',                                               1, 6, 'debit',  'expense',      false),
  ('62', 'Gastos de personal, directores y gerentes',                              1, 6, 'debit',  'expense',      false),
  ('63', 'Gastos de servicios prestados por terceros',                             1, 6, 'debit',  'expense',      false),
  ('64', 'Gastos por tributos',                                                    1, 6, 'debit',  'expense',      false),
  ('65', 'Otros gastos de gestión',                                                1, 6, 'debit',  'expense',      false),
  ('67', 'Gastos financieros',                                                     1, 6, 'debit',  'expense',      false),
  ('68', 'Valuación y deterioro de activos y provisiones',                         1, 6, 'debit',  'expense',      false),
  ('69', 'Costo de ventas',                                                        1, 6, 'debit',  'expense',      false),
  ('70', 'Ventas',                                                                 1, 7, 'credit', 'income',       false),
  ('74', 'Descuentos, rebajas y bonificaciones concedidos',                        1, 7, 'debit',  'income',       false),
  ('75', 'Otros ingresos de gestión',                                              1, 7, 'credit', 'income',       false),
  ('77', 'Ingresos financieros',                                                   1, 7, 'credit', 'income',       false),
  ('79', 'Cargas imputables a cuentas de costos y gastos',                         1, 7, 'credit', 'intermediate', false),
  ('94', 'Gastos administrativos',                                                 1, 9, 'debit',  'analytic',     false),
  ('95', 'Gastos de ventas',                                                       1, 9, 'debit',  'analytic',     false),
  ('97', 'Gastos financieros',                                                     1, 9, 'debit',  'analytic',     false)
ON CONFLICT (code) DO NOTHING;

-- ─── Diarios contables ──────────────────────────────────────────────────────
INSERT INTO journals (code, name) VALUES
  ('VEN', 'Ventas'),
  ('COM', 'Compras'),
  ('CAJ', 'Caja y bancos'),
  ('INV', 'Inventarios'),
  ('GEN', 'General'),
  ('APE', 'Apertura'),
  ('CIE', 'Cierre')
ON CONFLICT (code) DO NOTHING;

-- ─── Ejercicios y periodos (0 = apertura, 1–12, 13 = cierre) ────────────────
INSERT INTO fiscal_years (year) VALUES (2026), (2027) ON CONFLICT (year) DO NOTHING;

INSERT INTO accounting_periods (id, fiscal_year, month)
SELECT gen_random_uuid(), y.year, m.month
FROM fiscal_years y CROSS JOIN generate_series(0, 13) AS m(month)
WHERE y.year IN (2026, 2027)
ON CONFLICT (fiscal_year, month) DO NOTHING;

-- ─── Centros de costo (destino) y categorías de gasto ───────────────────────
INSERT INTO cost_centers (id, code, name, destination_account_code) VALUES
  (gen_random_uuid(), 'ADM', 'Administración', '94'),
  (gen_random_uuid(), 'VEN', 'Ventas y marketing', '95'),
  (gen_random_uuid(), 'FIN', 'Financiero', '97')
ON CONFLICT (code) DO NOTHING;

INSERT INTO expense_categories (id, code, name, account_code, default_cost_center_id)
SELECT gen_random_uuid(), c.code, c.name, c.account, cc.id
FROM (VALUES
  ('cloud_services',   'Servicios cloud (Vercel, Neon, Resend…)', '63', 'ADM'),
  ('advertising',      'Publicidad digital',                      '63', 'VEN'),
  ('payment_fees',     'Comisiones de pasarela de pago',          '63', 'VEN'),
  ('shipping_carriers','Couriers y transporte',                   '63', 'VEN'),
  ('professional_fees','Honorarios profesionales',                '63', 'ADM'),
  ('bank_fees',        'Comisiones bancarias e ITF',              '67', 'FIN'),
  ('office_supplies',  'Útiles y suministros',                    '65', 'ADM')
) AS c(code, name, account, cost_center)
JOIN cost_centers cc ON cc.code = c.cost_center
ON CONFLICT (code) DO NOTHING;

-- ─── Series de comprobantes por canal ───────────────────────────────────────
INSERT INTO invoice_series (id, doc_type, series, channel) VALUES
  (gen_random_uuid(), 'boleta',       'B001', 'ecommerce'),
  (gen_random_uuid(), 'factura',      'F001', 'ecommerce'),
  (gen_random_uuid(), 'nota_credito', 'BC01', 'ecommerce'),
  (gen_random_uuid(), 'nota_credito', 'FC01', 'ecommerce'),
  (gen_random_uuid(), 'factura',      'F002', 'b2b'),
  (gen_random_uuid(), 'nota_credito', 'FC02', 'b2b')
ON CONFLICT (doc_type, series) DO NOTHING;

-- ─── Lista de precios por defecto ───────────────────────────────────────────
INSERT INTO price_lists (id, code, name, is_default)
VALUES (gen_random_uuid(), 'DEFAULT', 'Precio de venta general (con IGV)', true)
ON CONFLICT (code) DO NOTHING;

-- ─── Almacén principal con ubicación GENERAL por defecto + cuarentena ───────
INSERT INTO warehouses (id, code, name, kind, sells_online, priority)
VALUES (gen_random_uuid(), 'ALM01', 'Almacén principal', 'central', true, 100)
ON CONFLICT (code) DO NOTHING;

INSERT INTO locations (id, warehouse_id, code, name, kind, is_default)
SELECT gen_random_uuid(), w.id, l.code, l.name, l.kind::location_kind, l.is_default
FROM warehouses w
CROSS JOIN (VALUES
  ('GENERAL',    'Ubicación general', 'storage',    true),
  ('CUARENTENA', 'Cuarentena',        'quarantine', false)
) AS l(code, name, kind, is_default)
WHERE w.code = 'ALM01'
ON CONFLICT (warehouse_id, code) DO NOTHING;

-- ─── Política de cobranza por defecto ───────────────────────────────────────
INSERT INTO dunning_policies (id, code, name, is_default)
VALUES (gen_random_uuid(), 'DEFAULT', 'Cobranza estándar B2B', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO dunning_steps (id, policy_id, offset_days, action, channel, template_code, blocks_credit)
SELECT gen_random_uuid(), p.id, s.offset_days, s.action, s.channel, s.template_code, s.blocks_credit
FROM dunning_policies p
CROSS JOIN (VALUES
  (-3, 'reminder',      'email', 'dunning_reminder',      false),
  ( 0, 'notice',        'email', 'dunning_due_today',     false),
  ( 7, 'notice',        'email', 'dunning_overdue_1',     false),
  ( 7, 'call',          'phone', NULL,                    false),
  (15, 'block_credit',  'email', 'dunning_overdue_2',     true),
  (30, 'formal_letter', 'email', 'dunning_formal_letter', true)
) AS s(offset_days, action, channel, template_code, blocks_credit)
WHERE p.code = 'DEFAULT'
ON CONFLICT (policy_id, offset_days, action) DO NOTHING;
