-- ─────────────────────────────────────────────────────────────────────────────
-- Importaciones (doc 20): permisos, categorías de gasto de importación, cuentas de costos
-- vinculados y de percepciones, y reglas de la liquidación (revaloración) y del pago de la DAM.
-- ⚠️ Cuentas y reglas a validar con el contador. Idempotente.
-- ─────────────────────────────────────────────────────────────────────────────

INSERT INTO permissions (code, system, description) VALUES
  ('erp:customs.read',   'erp', 'Ver expedientes de importación, DAM, gastos y liquidaciones'),
  ('erp:customs.manage', 'erp', 'Abrir expedientes, registrar DAM y gastos, y liquidar importaciones'),
  ('erp:customs.pay',    'erp', 'Registrar el pago de la DAM')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code
FROM (VALUES
  ('admin',      'erp:customs.%'),
  ('manager',    'erp:customs.read'),
  ('manager',    'erp:customs.manage'),
  ('purchasing', 'erp:customs.read'),
  ('purchasing', 'erp:customs.manage'),
  ('treasury',   'erp:customs.read'),
  ('treasury',   'erp:customs.pay'),
  ('accountant', 'erp:customs.read'),
  ('payables',   'erp:customs.read')
) AS m(role_code, pattern)
JOIN roles r ON r.code = m.role_code
JOIN permissions p ON p.code LIKE m.pattern
ON CONFLICT DO NOTHING;

-- Costos vinculados con las compras (PCGE 609) y el IGV de las percepciones.
INSERT INTO accounts (code, name, parent_code, level, element, nature, type, is_postable, requires_third_party, is_monetary)
VALUES
  ('609',   'Costos vinculados con las compras',                   '60',   2, 6, 'debit', 'expense', false, false, false),
  ('6091',  'Costos vinculados con las compras de mercaderías',    '609',  3, 6, 'debit', 'expense', false, false, false),
  ('60911', 'Transporte',                                          '6091', 4, 6, 'debit', 'expense', true,  false, false),
  ('60912', 'Seguros',                                             '6091', 4, 6, 'debit', 'expense', true,  false, false),
  ('60913', 'Derechos aduaneros',                                  '6091', 4, 6, 'debit', 'expense', true,  false, false),
  ('60915', 'Comisiones (agente de aduanas)',                      '6091', 4, 6, 'debit', 'expense', true,  false, false),
  ('60918', 'Otros costos vinculados (almacén, transporte local)', '6091', 4, 6, 'debit', 'expense', true,  false, false),
  ('40113', 'IGV — Régimen de percepciones',                       '4011', 4, 4, 'debit', 'liability', true, false, false)
ON CONFLICT (code) DO NOTHING;

-- Categorías de gasto de las facturas de la importación (sin centro de costo: la 60 no tiene destino).
INSERT INTO expense_categories (id, code, name, account_code, default_cost_center_id)
SELECT gen_random_uuid(), c.code, c.name, c.account, NULL
FROM (VALUES
  ('import_freight',       'Importación — flete',                     '60911'),
  ('import_insurance',     'Importación — seguro',                    '60912'),
  ('import_customs_agent', 'Importación — agente de aduanas',         '60915'),
  ('import_other',         'Importación — almacén y otros vinculados', '60918')
) AS c(code, name, account)
ON CONFLICT (code) DO NOTHING;

INSERT INTO account_determinations (id, key, dimensions, account_code, priority, valid_from)
SELECT gen_random_uuid(), v.key, v.dimensions::jsonb, v.account, 0, DATE '2020-01-01'
  FROM (VALUES
    ('customs_duties',     '{}', '60913'),
    ('import_tax_credit',  '{}', '40111'),
    ('import_perception',  '{}', '40113')
  ) AS v(key, dimensions, account)
 WHERE NOT EXISTS (
   SELECT 1 FROM account_determinations d WHERE d.key = v.key AND d.dimensions = v.dimensions::jsonb
 );

INSERT INTO posting_rules (id, code, name, event_type, conditions, journal_code, description_template, priority, valid_from)
VALUES
  (gen_random_uuid(), 'inventory-cost-revaluation', 'Liquidación de importación (revaloración del costo)',
   'inventory.document', '{"documentType":"cost_revaluation"}', 'INV', 'Liquidación de importación {document}', 0, DATE '2020-01-01'),
  (gen_random_uuid(), 'customs-declaration', 'Pago de la DAM (tributos de importación)',
   'customs_declaration.paid', '{}', 'COM', 'DAM {document}', 0, DATE '2020-01-01')
ON CONFLICT (code) DO NOTHING;

INSERT INTO posting_rule_lines (id, rule_id, line_number, side, account_code, determination_key, amount_source, conditions, cost_center_source, third_party_source)
SELECT gen_random_uuid(), r.id, v.line, v.side::account_nature, v.account, v.key, v.amount, NULL, NULL, NULL
  FROM posting_rules r
  JOIN (VALUES
    ('inventory-cost-revaluation', 1, 'debit',  '2011', NULL,                'revaluedCents'),
    ('inventory-cost-revaluation', 2, 'debit',  '6911', NULL,                'costOfSalesCents'),
    ('inventory-cost-revaluation', 3, 'credit', '6111', NULL,                'revaluationCents'),
    ('customs-declaration',        1, 'debit',  NULL,   'customs_duties',    'dutiesCents'),
    ('customs-declaration',        2, 'debit',  NULL,   'import_tax_credit', 'igvCents'),
    ('customs-declaration',        3, 'debit',  NULL,   'import_perception', 'perceptionCents'),
    ('customs-declaration',        4, 'credit', NULL,   'bank',              'totalCents')
  ) AS v(rule_code, line, side, account, key, amount)
    ON r.code = v.rule_code
ON CONFLICT (rule_id, line_number) DO NOTHING;
