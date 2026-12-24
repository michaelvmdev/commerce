-- ─────────────────────────────────────────────────────────────────────────────
-- Contabilidad fase A (doc 16 §5): subcuentas imputables, determinaciones y reglas de
-- contabilización PROPUESTAS. ⚠️ Validar con el contador (decisiones 2, 3, 4 y 10 del doc 16):
-- son configuración editable (`/accounting/*`), no código. Idempotente: no pisa cambios.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── Subcuentas del PCGE 2019 que usan las reglas ───────────────────────────
INSERT INTO accounts (code, name, parent_code, level, element, nature, type, is_postable, requires_third_party, is_monetary)
VALUES
  ('103',   'Efectivo en tránsito',                                  '10',   2, 1, 'debit',  'asset',     false, false, true),
  ('1031',  'Efectivo en tránsito (transferencias entre cuentas propias)', '103', 3, 1, 'debit', 'asset', true, false, true),
  ('104',   'Cuentas corrientes en instituciones financieras',       '10',   2, 1, 'debit',  'asset',     false, false, true),
  ('1041',  'Cuentas corrientes operativas',                         '104',  3, 1, 'debit',  'asset',     true,  false, true),
  ('121',   'Facturas, boletas y otros comprobantes por cobrar',     '12',   2, 1, 'debit',  'asset',     false, false, true),
  ('1212',  'Emitidas en cartera (venta directa B2B)',               '121',  3, 1, 'debit',  'asset',     true,  true,  true),
  ('162',   'Reclamaciones a terceros',                              '16',   2, 1, 'debit',  'asset',     false, false, false),
  ('1629',  'Otras reclamaciones (contracargos de la pasarela)',     '162',  3, 1, 'debit',  'asset',     true,  false, false),
  ('168',   'Otras cuentas por cobrar diversas',                     '16',   2, 1, 'debit',  'asset',     false, false, false),
  ('1682',  'Otras cuentas por cobrar',                              '168',  3, 1, 'debit',  'asset',     false, false, false),
  ('16821', 'Pasarela de pagos — Culqi (cobros por liquidar)',       '1682', 4, 1, 'debit',  'asset',     true,  false, false),
  ('16822', 'Partidas por identificar (cuenta puente)',              '1682', 4, 1, 'debit',  'asset',     true,  false, false),
  ('201',   'Mercaderías manufacturadas',                            '20',   2, 2, 'debit',  'asset',     false, false, false),
  ('2011',  'Mercaderías manufacturadas — costo',                    '201',  3, 2, 'debit',  'asset',     true,  false, false),
  ('401',   'Gobierno central',                                      '40',   2, 4, 'credit', 'liability', false, false, false),
  ('4011',  'Impuesto general a las ventas',                         '401',  3, 4, 'credit', 'liability', false, false, false),
  ('40111', 'IGV — Cuenta propia',                                   '4011', 4, 4, 'credit', 'liability', true,  false, false),
  ('421',   'Facturas, boletas y otros comprobantes por pagar',      '42',   2, 4, 'credit', 'liability', false, false, true),
  ('4212',  'Facturas por pagar — emitidas',                         '421',  3, 4, 'credit', 'liability', true,  true,  true),
  ('591',   'Utilidades no distribuidas',                            '59',   2, 5, 'credit', 'equity',    false, false, false),
  ('5911',  'Utilidades acumuladas (contrapartida del saldo inicial)', '591', 3, 5, 'credit', 'equity',   true,  false, false),
  ('601',   'Mercaderías',                                           '60',   2, 6, 'debit',  'expense',   false, false, false),
  ('6011',  'Mercaderías manufacturadas',                            '601',  3, 6, 'debit',  'expense',   true,  false, false),
  ('611',   'Mercaderías',                                           '61',   2, 6, 'debit',  'expense',   false, false, false),
  ('6111',  'Mercaderías manufacturadas',                            '611',  3, 6, 'debit',  'expense',   true,  false, false),
  ('631',   'Transporte, correos y gastos de viaje',                 '63',   2, 6, 'debit',  'expense',   false, false, false),
  ('6311',  'Transporte',                                            '631',  3, 6, 'debit',  'expense',   true,  false, false),
  ('632',   'Asesoría y consultoría',                                '63',   2, 6, 'debit',  'expense',   false, false, false),
  ('6321',  'Administrativa',                                        '632',  3, 6, 'debit',  'expense',   true,  false, false),
  ('637',   'Publicidad, publicaciones, relaciones públicas',        '63',   2, 6, 'debit',  'expense',   false, false, false),
  ('6371',  'Publicidad',                                            '637',  3, 6, 'debit',  'expense',   true,  false, false),
  ('639',   'Otros servicios prestados por terceros',                '63',   2, 6, 'debit',  'expense',   false, false, false),
  ('6391',  'Gastos bancarios y comisiones de la pasarela',          '639',  3, 6, 'debit',  'expense',   true,  false, false),
  ('6399',  'Otros servicios prestados por terceros',                '639',  3, 6, 'debit',  'expense',   true,  false, false),
  ('641',   'Gobierno central',                                      '64',   2, 6, 'debit',  'expense',   false, false, false),
  ('6412',  'Impuesto a las transacciones financieras (ITF)',        '641',  3, 6, 'debit',  'expense',   true,  false, false),
  ('656',   'Suministros',                                           '65',   2, 6, 'debit',  'expense',   false, false, false),
  ('6561',  'Suministros',                                           '656',  3, 6, 'debit',  'expense',   true,  false, false),
  ('659',   'Otros gastos de gestión',                               '65',   2, 6, 'debit',  'expense',   false, false, false),
  ('6599',  'Otros gastos de gestión (mermas, desmedros, robos)',    '659',  3, 6, 'debit',  'expense',   true,  false, false),
  ('676',   'Diferencia de cambio',                                  '67',   2, 6, 'debit',  'expense',   true,  false, false),
  ('691',   'Mercaderías',                                           '69',   2, 6, 'debit',  'expense',   false, false, false),
  ('6911',  'Mercaderías manufacturadas',                            '691',  3, 6, 'debit',  'expense',   true,  false, false),
  ('701',   'Mercaderías',                                           '70',   2, 7, 'credit', 'income',    false, false, false),
  ('7011',  'Mercaderías manufacturadas',                            '701',  3, 7, 'credit', 'income',    true,  false, false),
  ('704',   'Prestación de servicios',                               '70',   2, 7, 'credit', 'income',    false, false, false),
  ('7041',  'Terceros (envíos cobrados)',                            '704',  3, 7, 'credit', 'income',    true,  false, false),
  ('759',   'Otros ingresos de gestión',                             '75',   2, 7, 'credit', 'income',    false, false, false),
  ('7599',  'Otros ingresos de gestión (sobrantes de inventario)',   '759',  3, 7, 'credit', 'income',    true,  false, false),
  ('772',   'Rendimientos ganados',                                  '77',   2, 7, 'credit', 'income',    false, false, false),
  ('7721',  'Depósitos en instituciones financieras',                '772',  3, 7, 'credit', 'income',    true,  false, false),
  ('776',   'Diferencia de cambio',                                  '77',   2, 7, 'credit', 'income',    true,  false, false),
  ('791',   'Cargas imputables a cuentas de costos y gastos',        '79',   2, 7, 'credit', 'intermediate', false, false, false),
  ('7911',  'Cargas imputables a cuentas de costos y gastos',        '791',  3, 7, 'credit', 'intermediate', true, false, false)
ON CONFLICT (code) DO NOTHING;

-- Destinos (elemento 9, asiento de destino con la 79): imputables mientras no tengan subcuentas.
UPDATE accounts a SET is_postable = true
 WHERE a.code IN ('94', '95', '97') AND NOT a.is_postable
   AND NOT EXISTS (SELECT 1 FROM accounts c WHERE c.parent_code = a.code);

-- Categorías de gasto: de la cuenta de 2 dígitos a una subcuenta imputable (solo si no se cambió).
UPDATE expense_categories e SET account_code = v.account
  FROM (VALUES
    ('cloud_services',    '6399'),
    ('advertising',       '6371'),
    ('payment_fees',      '6391'),
    ('shipping_carriers', '6311'),
    ('professional_fees', '6321'),
    ('bank_fees',         '6391'),
    ('office_supplies',   '6561')
  ) AS v(code, account)
 WHERE e.code = v.code AND e.account_code IN ('63', '65', '67');

-- ─── Determinación de cuentas por dimensiones ───────────────────────────────
INSERT INTO account_determinations (id, key, dimensions, account_code, priority, valid_from)
SELECT gen_random_uuid(), v.key, v.dimensions::jsonb, v.account, 0, DATE '2020-01-01'
  FROM (VALUES
    ('receivable',       '{"channel":"ecommerce"}',          '16821'),
    ('receivable',       '{"channel":"b2b"}',                '1212'),
    ('sales_account',    '{}',                               '7011'),
    ('sales_account',    '{"itemKind":"service"}',           '7041'),
    ('bank',             '{}',                               '1041'),
    ('purchase_account', '{"hasPurchaseOrder":"true"}',      '6011'),
    ('purchase_account', '{}',                               '6399'),
    ('destination',      '{}',                               '94'),
    ('inventory_loss',   '{}',                               '6599'),
    ('inventory_gain',   '{}',                               '7599'),
    ('bank_concept',     '{"matchType":"bank_fee"}',         '6391'),
    ('bank_concept',     '{"matchType":"itf"}',              '6412'),
    ('bank_concept',     '{"matchType":"interest"}',         '7721'),
    ('bank_concept',     '{"matchType":"internal_transfer"}', '1031'),
    ('bank_concept',     '{"matchType":"other"}',            '16822'),
    ('fx_revaluation_gain', '{}',                            '776'),
    ('fx_revaluation_loss', '{}',                            '676')
  ) AS v(key, dimensions, account)
 WHERE NOT EXISTS (
   SELECT 1 FROM account_determinations d WHERE d.key = v.key AND d.dimensions = v.dimensions::jsonb
 );

-- ─── Reglas de contabilización ──────────────────────────────────────────────
INSERT INTO posting_rules (id, code, name, event_type, conditions, journal_code, description_template, priority, valid_from)
VALUES
  (gen_random_uuid(), 'sales-invoice',            'Venta con boleta o factura (ingreso al emitir)', 'sales_invoice.issued',        '{}', 'VEN', 'Venta {document}',            0, DATE '2020-01-01'),
  (gen_random_uuid(), 'sales-credit-note',        'Nota de crédito de venta',                       'sales_credit_note.issued',    '{}', 'VEN', 'Nota de crédito {document}',  0, DATE '2020-01-01'),
  (gen_random_uuid(), 'inventory-sale-shipment',  'Costo de ventas al despachar',                   'inventory.document',          '{"documentType":"sale_shipment"}',   'INV', 'Costo de ventas {document}', 0, DATE '2020-01-01'),
  (gen_random_uuid(), 'inventory-customer-return','Reingreso por devolución de cliente',            'inventory.document',          '{"documentType":"customer_return"}', 'INV', 'Devolución {document}',      0, DATE '2020-01-01'),
  (gen_random_uuid(), 'inventory-purchase-receipt','Ingreso al almacén por compra (destino de la 60)', 'inventory.document',       '{"documentType":"purchase_receipt"}','INV', 'Ingreso por compra {document}', 0, DATE '2020-01-01'),
  (gen_random_uuid(), 'inventory-initial-balance','Saldo inicial de inventario',                    'inventory.document',          '{"documentType":"initial_balance"}', 'APE', 'Saldo inicial {document}',   0, DATE '2020-01-01'),
  (gen_random_uuid(), 'inventory-adjustments',    'Ajustes de inventario (sobrantes, mermas, robos)', 'inventory.document',        '{"documentType":["count_adjustment","shrinkage","damage","theft","internal_consumption"]}', 'INV', 'Ajuste {document}', 0, DATE '2020-01-01'),
  (gen_random_uuid(), 'supplier-invoice',         'Factura de proveedor',                           'supplier_invoice.registered', '{}', 'COM', 'Compra {document}',           0, DATE '2020-01-01'),
  (gen_random_uuid(), 'supplier-payment',         'Pago a proveedor',                               'supplier_payment.sent',       '{}', 'CAJ', 'Pago {document}',             0, DATE '2020-01-01'),
  (gen_random_uuid(), 'detraction-deposit',       'Depósito de detracción',                         'detraction.deposited',        '{}', 'CAJ', 'Detracción {document}',       0, DATE '2020-01-01'),
  (gen_random_uuid(), 'psp-settlement',           'Liquidación de Culqi depositada',                'psp_settlement.deposited',    '{}', 'CAJ', 'Liquidación {document}',      0, DATE '2020-01-01'),
  (gen_random_uuid(), 'bank-concepts',            'Comisiones, ITF, intereses y otros del banco',   'bank.concepts',               '{}', 'CAJ', 'Banco {document}',            0, DATE '2020-01-01')
ON CONFLICT (code) DO NOTHING;

INSERT INTO posting_rule_lines (id, rule_id, line_number, side, account_code, determination_key, amount_source, conditions, cost_center_source, third_party_source)
SELECT gen_random_uuid(), r.id, v.line, v.side::account_nature, v.account, v.key, v.amount, v.conditions::jsonb, v.cost_center, v.party
  FROM posting_rules r
  JOIN (VALUES
    ('sales-invoice',             1, 'debit',  NULL,    'receivable',       'totalCents',       NULL, NULL, 'document'),
    ('sales-invoice',             2, 'credit', NULL,    'sales_account',    'items.baseCents',  NULL, NULL, NULL),
    ('sales-invoice',             3, 'credit', '40111', NULL,               'igvCents',         NULL, NULL, NULL),
    ('sales-credit-note',         1, 'debit',  NULL,    'sales_account',    'items.baseCents',  NULL, NULL, NULL),
    ('sales-credit-note',         2, 'debit',  '40111', NULL,               'igvCents',         NULL, NULL, NULL),
    ('sales-credit-note',         3, 'credit', NULL,    'receivable',       'totalCents',       NULL, NULL, 'document'),
    ('inventory-sale-shipment',   1, 'debit',  '6911',  NULL,               'outCostCents',     NULL, NULL, NULL),
    ('inventory-sale-shipment',   2, 'credit', '2011',  NULL,               'outCostCents',     NULL, NULL, NULL),
    ('inventory-customer-return', 1, 'debit',  '2011',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-customer-return', 2, 'credit', '6911',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-purchase-receipt',1, 'debit',  '2011',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-purchase-receipt',2, 'credit', '6111',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-initial-balance', 1, 'debit',  '2011',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-initial-balance', 2, 'credit', '5911',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-adjustments',     1, 'debit',  '2011',  NULL,               'inCostCents',      NULL, NULL, NULL),
    ('inventory-adjustments',     2, 'credit', NULL,    'inventory_gain',   'inCostCents',      NULL, NULL, NULL),
    ('inventory-adjustments',     3, 'debit',  NULL,    'inventory_loss',   'outCostCents',     NULL, NULL, NULL),
    ('inventory-adjustments',     4, 'credit', '2011',  NULL,               'outCostCents',     NULL, NULL, NULL),
    ('supplier-invoice',          1, 'debit',  NULL,    'purchase_account', 'costCents',        NULL, 'document', NULL),
    ('supplier-invoice',          2, 'debit',  '40111', NULL,               'igvCents',         NULL, NULL, NULL),
    ('supplier-invoice',          3, 'credit', '4212',  NULL,               'totalCents',       NULL, NULL, 'document'),
    ('supplier-invoice',          4, 'debit',  NULL,    'destination',      'costCents',        '{"hasPurchaseOrder":"false"}', 'document', NULL),
    ('supplier-invoice',          5, 'credit', '7911',  NULL,               'costCents',        '{"hasPurchaseOrder":"false"}', NULL, NULL),
    ('supplier-payment',          1, 'debit',  '4212',  NULL,               'payableCents',     NULL, NULL, 'document'),
    ('supplier-payment',          2, 'credit', NULL,    'bank',             'bankCents',        NULL, NULL, NULL),
    ('supplier-payment',          3, 'credit', '776',   NULL,               'fxGainCents',      NULL, NULL, NULL),
    ('supplier-payment',          4, 'debit',  '676',   NULL,               'fxLossCents',      NULL, NULL, NULL),
    ('detraction-deposit',        1, 'debit',  '4212',  NULL,               'amountCents',      NULL, NULL, 'document'),
    ('detraction-deposit',        2, 'credit', NULL,    'bank',             'amountCents',      NULL, NULL, NULL),
    ('psp-settlement',            1, 'debit',  NULL,    'bank',             'netCents',         NULL, NULL, NULL),
    ('psp-settlement',            2, 'debit',  '6391',  NULL,               'feesCents',        NULL, NULL, NULL),
    ('psp-settlement',            3, 'debit',  '40111', NULL,               'feesTaxCents',     NULL, NULL, NULL),
    ('psp-settlement',            4, 'debit',  '1629',  NULL,               'chargebacksCents', NULL, NULL, NULL),
    ('psp-settlement',            5, 'credit', '16821', NULL,               'receivableCents',  NULL, NULL, NULL),
    ('psp-settlement',            6, 'debit',  '95',    NULL,               'feesCents',        NULL, NULL, NULL),
    ('psp-settlement',            7, 'credit', '7911',  NULL,               'feesCents',        NULL, NULL, NULL),
    ('bank-concepts',             1, 'debit',  NULL,    'bank',             'items.amountCents', NULL, NULL, NULL),
    ('bank-concepts',             2, 'credit', NULL,    'bank_concept',     'items.amountCents', NULL, NULL, NULL)
  ) AS v(rule_code, line, side, account, key, amount, conditions, cost_center, party)
    ON r.code = v.rule_code
ON CONFLICT (rule_id, line_number) DO NOTHING;

-- ─── Planilla (resumen importado del sistema de planillas, doc 16 §13) ─────
-- ⚠️ Subcuentas a validar con el contador (AFP, renta de quinta, CTS, gratificaciones…).
INSERT INTO accounts (code, name, parent_code, level, element, nature, type, is_postable, requires_third_party, is_monetary)
VALUES
  ('403',   'Instituciones públicas',                                '40',   2, 4, 'credit', 'liability', false, false, true),
  ('4031',  'ESSALUD',                                               '403',  3, 4, 'credit', 'liability', true,  false, true),
  ('411',   'Remuneraciones por pagar',                              '41',   2, 4, 'credit', 'liability', false, false, true),
  ('4111',  'Sueldos y salarios por pagar',                          '411',  3, 4, 'credit', 'liability', true,  false, true),
  ('417',   'Administradoras de fondos de pensiones',                '41',   2, 4, 'credit', 'liability', false, false, true),
  ('4171',  'AFP y ONP por pagar',                                   '417',  3, 4, 'credit', 'liability', true,  false, true),
  ('621',   'Remuneraciones',                                        '62',   2, 6, 'debit',  'expense',   false, false, false),
  ('6211',  'Sueldos y salarios',                                    '621',  3, 6, 'debit',  'expense',   true,  false, false),
  ('627',   'Seguridad, previsión social y otras contribuciones',    '62',   2, 6, 'debit',  'expense',   false, false, false),
  ('6271',  'Régimen de prestaciones de salud (ESSALUD)',            '627',  3, 6, 'debit',  'expense',   true,  false, false)
ON CONFLICT (code) DO NOTHING;

-- Cuentas puente: deben quedar en cero al cerrar el mes (doc 16 §12).
UPDATE accounts SET is_bridge = true WHERE code IN ('1031', '16822') AND NOT is_bridge;
