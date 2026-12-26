-- ─────────────────────────────────────────────────────────────────────────────
-- Punto de venta (doc 19): permisos y rol de cajero, series del canal, políticas de la caja y
-- contabilidad del turno. ⚠️ Cuentas, series, umbral de la boleta y reglas a validar con el
-- contador. Idempotente.
-- ─────────────────────────────────────────────────────────────────────────────

INSERT INTO permissions (code, system, description) VALUES
  ('erp:pos.read',   'erp', 'Ver cajas, turnos, ventas y devoluciones de la tienda física'),
  ('erp:pos.sell',   'erp', 'Abrir y cerrar su turno, vender, devolver y mover efectivo en caja'),
  ('erp:pos.manage', 'erp', 'Configurar cajas y reintentar los pasos pendientes de caja')
ON CONFLICT (code) DO NOTHING;

INSERT INTO roles (id, code, name, is_system) VALUES
  (gen_random_uuid(), 'cashier', 'Cajero (tienda física)', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code
FROM (VALUES
  ('admin',      'erp:pos.%'),
  ('manager',    'erp:pos.%'),
  ('cashier',    'erp:pos.read'),
  ('cashier',    'erp:pos.sell'),
  ('treasury',   'erp:pos.read'),
  ('accountant', 'erp:pos.read'),
  ('sales',      'erp:pos.read')
) AS m(role_code, pattern)
JOIN roles r ON r.code = m.role_code
JOIN permissions p ON p.code LIKE m.pattern
ON CONFLICT DO NOTHING;

-- Series del canal pos (doc 19 §3). ⚠️ Series por establecimiento o caja: pendiente.
INSERT INTO invoice_series (id, doc_type, series, channel) VALUES
  (gen_random_uuid(), 'boleta',       'B004', 'pos'),
  (gen_random_uuid(), 'factura',      'F004', 'pos'),
  (gen_random_uuid(), 'nota_credito', 'BC04', 'pos'),
  (gen_random_uuid(), 'nota_credito', 'FC04', 'pos')
ON CONFLICT (doc_type, series) DO NOTHING;

-- Políticas de la caja (con vigencia; se cambian con una versión nueva en `settings`).
INSERT INTO business_policies (id, key, value, valid_from, notes)
SELECT gen_random_uuid(), v.key, v.value::jsonb, DATE '2026-01-01', v.notes
  FROM (VALUES
    ('pos_max_discount_percent',            '10', 'Descuento máximo por línea que da el cajero (%)'),
    ('pos_cash_difference_tolerance_cents', '0',  'Diferencia de arqueo que no exige explicación (céntimos)')
  ) AS v(key, value, notes)
 WHERE NOT EXISTS (SELECT 1 FROM business_policies b WHERE b.key = v.key);

-- ⚠️ Boletas desde este monto identifican al comprador (validar con el contador).
INSERT INTO tax_parameters (id, key, value, value_json, valid_from, valid_to, notes)
SELECT gen_random_uuid(), 'boleta_identification_threshold_pen', 700, NULL, DATE '2016-01-01', NULL,
       'Boleta con documento del comprador desde este monto'
 WHERE NOT EXISTS (SELECT 1 FROM tax_parameters t WHERE t.key = 'boleta_identification_threshold_pen');

-- Contabilidad del turno (doc 19 §5).
INSERT INTO accounts (code, name, parent_code, level, element, nature, type, is_postable, requires_third_party, is_monetary)
VALUES
  ('101',   'Caja',                                       '10',   2, 1, 'debit', 'asset', false, false, true),
  ('1011',  'Caja — tiendas',                             '101',  3, 1, 'debit', 'asset', true,  false, true),
  ('16824', 'Ventas en tienda por cobrar (puente)',       '1682', 4, 1, 'debit', 'asset', true,  false, false),
  ('16825', 'Tarjetas y billeteras por liquidar',         '1682', 4, 1, 'debit', 'asset', true,  false, false)
ON CONFLICT (code) DO NOTHING;

UPDATE accounts SET is_bridge = true WHERE code = '16824' AND NOT is_bridge;

INSERT INTO account_determinations (id, key, dimensions, account_code, priority, valid_from)
SELECT gen_random_uuid(), v.key, v.dimensions::jsonb, v.account, 0, DATE '2020-01-01'
  FROM (VALUES
    ('receivable',        '{"channel":"pos"}',      '16824'),
    ('psp_receivable',    '{"provider":"niubiz"}',  '16825'),
    ('psp_receivable',    '{"provider":"izipay"}',  '16825'),
    ('psp_receivable',    '{"provider":"yape"}',    '16825'),
    ('psp_receivable',    '{"provider":"plin"}',    '16825'),
    ('pos_cash',          '{}',                     '1011'),
    ('pos_cash_transit',  '{}',                     '1031'),
    ('pos_cash_shortage', '{}',                     '6599'),
    ('pos_cash_overage',  '{}',                     '7599')
  ) AS v(key, dimensions, account)
 WHERE NOT EXISTS (
   SELECT 1 FROM account_determinations d WHERE d.key = v.key AND d.dimensions = v.dimensions::jsonb
 );

INSERT INTO posting_rules (id, code, name, event_type, conditions, journal_code, description_template, priority, valid_from)
VALUES
  (gen_random_uuid(), 'pos-session', 'Cierre de turno de caja', 'pos_session.closed', '{}', 'CAJ', 'Turno {document}', 0, DATE '2020-01-01')
ON CONFLICT (code) DO NOTHING;

INSERT INTO posting_rule_lines (id, rule_id, line_number, side, account_code, determination_key, amount_source, conditions, cost_center_source, third_party_source)
SELECT gen_random_uuid(), r.id, v.line, v.side::account_nature, v.account, v.key, v.amount, NULL, NULL, NULL
  FROM posting_rules r
  JOIN (VALUES
    ('pos-session',  1, 'debit',  NULL,    'pos_cash',          'cashCents'),
    ('pos-session',  2, 'debit',  NULL,    'psp_receivable',    'items.amountCents'),
    ('pos-session',  3, 'credit', '16824', NULL,                'salesCents'),
    ('pos-session',  4, 'debit',  NULL,    'pos_cash_transit',  'depositCents'),
    ('pos-session',  5, 'credit', NULL,    'pos_cash',          'depositCents'),
    ('pos-session',  6, 'debit',  NULL,    'pos_cash',          'payInCents'),
    ('pos-session',  7, 'credit', NULL,    'pos_cash_transit',  'payInCents'),
    ('pos-session',  8, 'debit',  NULL,    'pos_cash_transit',  'payOutCents'),
    ('pos-session',  9, 'credit', NULL,    'pos_cash',          'payOutCents'),
    ('pos-session', 10, 'debit',  NULL,    'pos_cash',          'overageCents'),
    ('pos-session', 11, 'credit', NULL,    'pos_cash_overage',  'overageCents'),
    ('pos-session', 12, 'debit',  NULL,    'pos_cash_shortage', 'shortageCents'),
    ('pos-session', 13, 'credit', NULL,    'pos_cash',          'shortageCents')
  ) AS v(rule_code, line, side, account, key, amount)
    ON r.code = v.rule_code
ON CONFLICT (rule_id, line_number) DO NOTHING;
