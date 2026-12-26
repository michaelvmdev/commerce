-- ─────────────────────────────────────────────────────────────────────────────
-- Marketplaces (doc 18): permisos, series del canal y contabilidad de la cuenta por cobrar al
-- marketplace. ⚠️ Subcuenta, series y reglas a validar con el contador. Idempotente.
-- ─────────────────────────────────────────────────────────────────────────────

INSERT INTO permissions (code, system, description) VALUES
  ('erp:marketplaces.read',   'erp', 'Ver cuentas, publicaciones y pedidos de marketplaces'),
  ('erp:marketplaces.manage', 'erp', 'Configurar marketplaces y registrar o reintentar sus pedidos')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code
FROM (VALUES
  ('admin',      'erp:marketplaces.%'),
  ('manager',    'erp:marketplaces.%'),
  ('sales',      'erp:marketplaces.%'),
  ('warehouse',  'erp:marketplaces.read'),
  ('treasury',   'erp:marketplaces.read'),
  ('accountant', 'erp:marketplaces.read')
) AS m(role_code, pattern)
JOIN roles r ON r.code = m.role_code
JOIN permissions p ON p.code LIKE m.pattern
ON CONFLICT DO NOTHING;

-- Series del canal marketplace (doc 18 §5.2).
INSERT INTO invoice_series (id, doc_type, series, channel) VALUES
  (gen_random_uuid(), 'boleta',       'B003', 'marketplace'),
  (gen_random_uuid(), 'factura',      'F003', 'marketplace'),
  (gen_random_uuid(), 'nota_credito', 'BC03', 'marketplace'),
  (gen_random_uuid(), 'nota_credito', 'FC03', 'marketplace')
ON CONFLICT (doc_type, series) DO NOTHING;

-- Lo que nos deben los marketplaces hasta que liquidan (doc 18 §6).
INSERT INTO accounts (code, name, parent_code, level, element, nature, type, is_postable, requires_third_party, is_monetary)
VALUES
  ('16823', 'Marketplaces — ventas por liquidar', '1682', 4, 1, 'debit', 'asset', true, false, false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO account_determinations (id, key, dimensions, account_code, priority, valid_from)
SELECT gen_random_uuid(), v.key, v.dimensions::jsonb, v.account, 0, DATE '2020-01-01'
  FROM (VALUES
    ('receivable',     '{"channel":"marketplace"}', '16823'),
    ('psp_receivable', '{}',                        '16823'),
    ('psp_receivable', '{"provider":"culqi"}',      '16821')
  ) AS v(key, dimensions, account)
 WHERE NOT EXISTS (
   SELECT 1 FROM account_determinations d WHERE d.key = v.key AND d.dimensions = v.dimensions::jsonb
 );

-- La liquidación abona la cuenta por cobrar de su proveedor (Culqi o el marketplace), no una fija.
UPDATE posting_rule_lines l
   SET account_code = NULL, determination_key = 'psp_receivable'
  FROM posting_rules r
 WHERE r.id = l.rule_id AND r.code = 'psp-settlement' AND l.line_number = 5 AND l.account_code = '16821';

UPDATE posting_rules
   SET name = 'Liquidación de pasarela o marketplace depositada'
 WHERE code = 'psp-settlement' AND name = 'Liquidación de Culqi depositada';
