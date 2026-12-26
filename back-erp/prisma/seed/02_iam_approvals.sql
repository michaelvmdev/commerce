-- ════════════════════════════════════════════════════════════════════════════
-- erp_db — roles, permisos (ERP + e-commerce) y políticas de aprobación.
-- El iam del ERP es el proveedor de identidad único del personal (doc 17 §3.2).
-- No crea usuarios: el primer admin se crea con un comando de la aplicación.
-- ════════════════════════════════════════════════════════════════════════════

INSERT INTO roles (id, code, name, is_system) VALUES
  (gen_random_uuid(), 'admin',            'Administrador',            true),
  (gen_random_uuid(), 'manager',          'Gerente / supervisor',     true),
  (gen_random_uuid(), 'warehouse',        'Almacén',                  true),
  (gen_random_uuid(), 'sales',            'Ventas',                   true),
  (gen_random_uuid(), 'billing',          'Facturación',              true),
  (gen_random_uuid(), 'purchasing',       'Compras',                  true),
  (gen_random_uuid(), 'payables',         'Cuentas por pagar',        true),
  (gen_random_uuid(), 'treasury',         'Tesorería',                true),
  (gen_random_uuid(), 'accountant',       'Contabilidad',             true),
  (gen_random_uuid(), 'marketing',        'Marketing (tienda)',       true),
  (gen_random_uuid(), 'customer_service', 'Atención al cliente',      true),
  (gen_random_uuid(), 'merchandising',    'Catálogo (tienda)',        true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO permissions (code, system, description) VALUES
  ('erp:users.manage',                    'erp', 'Gestionar usuarios y roles'),
  ('erp:settings.manage',                 'erp', 'Configuración de empresa, series, parámetros y políticas'),
  ('erp:approvals.decide',                'erp', 'Aprobar o rechazar solicitudes'),
  ('erp:imports.run',                     'erp', 'Ejecutar importaciones masivas'),
  ('erp:audit.read',                      'erp', 'Leer auditoría'),
  ('erp:products.read',                   'erp', 'Ver productos'),
  ('erp:products.write',                  'erp', 'Crear y editar productos'),
  ('erp:prices.write',                    'erp', 'Editar listas de precios'),
  ('erp:inventory.read',                  'erp', 'Ver stock y movimientos'),
  ('erp:inventory.move',                  'erp', 'Recepciones, despachos, transferencias'),
  ('erp:inventory.adjust',                'erp', 'Ajustes de inventario (mermas, conteos)'),
  ('erp:inventory.count',                 'erp', 'Registrar conteos'),
  ('erp:purchasing.read',                 'erp', 'Ver compras'),
  ('erp:purchasing.write',                'erp', 'Crear órdenes de compra'),
  ('erp:suppliers.write',                 'erp', 'Crear y editar proveedores'),
  ('erp:supplier_bank_accounts.verify',   'erp', 'Verificar cuentas bancarias de proveedores'),
  ('erp:payables.read',                   'erp', 'Ver cuentas por pagar'),
  ('erp:payables.write',                  'erp', 'Registrar facturas de proveedor'),
  ('erp:treasury.read',                   'erp', 'Ver tesorería'),
  ('erp:treasury.prepare_payments',       'erp', 'Preparar lotes de pago'),
  ('erp:treasury.reconcile',              'erp', 'Conciliar bancos y liquidaciones'),
  ('erp:sales.read',                      'erp', 'Ver ventas'),
  ('erp:sales.write',                     'erp', 'Crear cotizaciones y pedidos B2B'),
  ('erp:shipping.write',                  'erp', 'Gestionar despachos'),
  ('erp:returns.inspect',                 'erp', 'Recibir e inspeccionar devoluciones'),
  ('erp:billing.read',                    'erp', 'Ver comprobantes'),
  ('erp:billing.issue',                   'erp', 'Emitir comprobantes y notas'),
  ('erp:receivables.read',                'erp', 'Ver cuentas por cobrar'),
  ('erp:receivables.collect',             'erp', 'Registrar cobros y gestiones'),
  ('erp:receivables.write_off',           'erp', 'Solicitar castigos'),
  ('erp:accounting.read',                 'erp', 'Ver contabilidad'),
  ('erp:accounting.post',                 'erp', 'Registrar asientos'),
  ('erp:accounting.close_period',         'erp', 'Cerrar periodos contables'),
  ('erp:accounting.configure',            'erp', 'Plan de cuentas, reglas de contabilización y determinaciones'),
  ('erp:periods.reopen',                  'erp', 'Reabrir periodos contables cerrados (solo admin)'),
  ('erp:complaints.manage',               'erp', 'Gestionar reclamos'),
  ('erp:reports.read',                    'erp', 'Ver reportes'),
  ('ecommerce:orders.read',               'ecommerce', 'Ver pedidos de la tienda'),
  ('ecommerce:orders.manage',             'ecommerce', 'Cancelar y editar pedidos antes del despacho'),
  ('ecommerce:payments.refund',           'ecommerce', 'Devolver pagos de pedidos (Culqi)'),
  ('ecommerce:complaints.manage',         'ecommerce', 'Responder el Libro de Reclamaciones'),
  ('ecommerce:notifications.manage',      'ecommerce', 'Plantillas de correo, registro de envíos y supresión'),
  ('ecommerce:catalog.write',             'ecommerce', 'Fichas de producto, categorías, colecciones'),
  ('ecommerce:catalog.publish',           'ecommerce', 'Publicar y ocultar fichas en la tienda'),
  ('ecommerce:content.write',             'ecommerce', 'Páginas, banners, menús, textos legales'),
  ('ecommerce:legal.publish',             'ecommerce', 'Publicar textos legales y datos legales de la empresa'),
  ('ecommerce:promotions.write',          'ecommerce', 'Crear promociones y cupones'),
  ('ecommerce:customers.read',            'ecommerce', 'Ver clientes'),
  ('ecommerce:customers.write',           'ecommerce', 'Editar clientes y notas'),
  ('ecommerce:customers.data_requests',   'ecommerce', 'Atender solicitudes ARCO'),
  ('ecommerce:returns.manage',            'ecommerce', 'Aprobar devoluciones y cambios'),
  ('ecommerce:reviews.moderate',          'ecommerce', 'Moderar reseñas y preguntas'),
  ('ecommerce:feedback.manage',           'ecommerce', 'Encuestas y seguimiento de NPS'),
  ('ecommerce:support.manage',            'ecommerce', 'Tickets de atención al cliente'),
  ('ecommerce:loyalty.manage',            'ecommerce', 'Programa de puntos y ajustes'),
  ('ecommerce:marketing.write',           'ecommerce', 'Plantillas, flujos y campañas'),
  ('ecommerce:shipping_rates.write',      'ecommerce', 'Zonas, métodos y tarifas de envío'),
  ('ecommerce:integration.monitor',       'ecommerce', 'Ver eventos al ERP estacionados y fallas de integración')
ON CONFLICT (code) DO NOTHING;

-- Asignación por patrones (LIKE). El rol admin recibe todo.
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code
FROM (VALUES
  ('admin',            '%'),
  ('manager',          '%.read'),
  ('manager',          'erp:approvals.decide'),
  ('manager',          'erp:supplier_bank_accounts.verify'),
  ('manager',          'erp:inventory.adjust'),
  ('warehouse',        'erp:inventory.%'),
  ('warehouse',        'erp:shipping.write'),
  ('warehouse',        'erp:sales.read'),
  ('warehouse',        'erp:returns.inspect'),
  ('warehouse',        'erp:products.read'),
  ('warehouse',        'erp:purchasing.read'),
  ('sales',            'erp:sales.%'),
  ('sales',            'erp:products.read'),
  ('sales',            'erp:inventory.read'),
  ('sales',            'erp:receivables.read'),
  ('sales',            'erp:receivables.collect'),
  ('sales',            'ecommerce:orders.read'),
  ('billing',          'erp:billing.%'),
  ('billing',          'erp:sales.read'),
  ('purchasing',       'erp:purchasing.%'),
  ('purchasing',       'erp:suppliers.write'),
  ('purchasing',       'erp:products.read'),
  ('purchasing',       'erp:inventory.read'),
  ('payables',         'erp:payables.%'),
  ('payables',         'erp:purchasing.read'),
  ('treasury',         'erp:treasury.%'),
  ('treasury',         'erp:receivables.%'),
  ('treasury',         'erp:payables.read'),
  ('treasury',         'ecommerce:payments.refund'),
  ('treasury',         'ecommerce:orders.read'),
  ('accountant',       'erp:accounting.%'),
  ('accountant',       'erp:%.read'),
  ('marketing',        'ecommerce:promotions.write'),
  ('marketing',        'ecommerce:content.write'),
  ('marketing',        'ecommerce:marketing.write'),
  ('marketing',        'ecommerce:customers.read'),
  ('marketing',        'ecommerce:notifications.manage'),
  ('marketing',        'ecommerce:loyalty.manage'),
  ('customer_service', 'ecommerce:orders.%'),
  ('customer_service', 'ecommerce:customers.%'),
  ('customer_service', 'ecommerce:complaints.manage'),
  ('customer_service', 'ecommerce:notifications.manage'),
  ('customer_service', 'ecommerce:returns.manage'),
  ('customer_service', 'ecommerce:reviews.moderate'),
  ('customer_service', 'ecommerce:feedback.manage'),
  ('customer_service', 'ecommerce:support.manage'),
  ('customer_service', 'ecommerce:loyalty.manage'),
  ('customer_service', 'erp:complaints.manage'),
  ('merchandising',    'ecommerce:catalog.%'),
  ('merchandising',    'ecommerce:content.write'),
  ('merchandising',    'ecommerce:shipping_rates.write'),
  ('merchandising',    'erp:products.read'),
  ('merchandising',    'erp:inventory.read')
) AS m(role_code, pattern)
JOIN roles r ON r.code = m.role_code
JOIN permissions p ON p.code LIKE m.pattern
ON CONFLICT DO NOTHING;

-- Políticas de aprobación (decisiones de docs 14, 15, 16, 17). Nadie aprueba lo propio (trigger).
INSERT INTO approval_policies (id, document_type, name, conditions, levels, requires2fa, priority)
SELECT gen_random_uuid(), v.document_type, v.name, v.conditions::jsonb, v.levels::jsonb, v.requires2fa, v.priority
FROM (VALUES
  ('purchase_order',        'OC menor a S/ 5 000',               '{"maxAmountCents": 499999}',  '[{"level":1,"roles":["manager","admin"]}]', false, 10),
  ('purchase_order',        'OC desde S/ 5 000',                 '{"minAmountCents": 500000}',  '[{"level":1,"roles":["admin"]}]',           false, 20),
  ('payment_batch',         'Lote de pagos a proveedores',       '{}',                          '[{"level":1,"roles":["manager","admin"]}]', true,  10),
  ('supplier_bank_account', 'Alta o cambio de cuenta bancaria',  '{}',                          '[{"level":1,"roles":["manager","admin"]}]', true,  10),
  ('supplier_invoice',      'Factura sin OC o con excepciones',  '{}',                          '[{"level":1,"roles":["manager","admin"]}]', false, 10),
  ('manual_journal_entry',  'Asiento manual',                    '{}',                          '[{"level":1,"roles":["accountant","manager","admin"]}]', false, 10),
  ('inventory_adjustment',  'Ajuste de inventario',              '{}',                          '[{"level":1,"roles":["manager","admin"]}]', false, 10),
  ('sales_discount',        'Descuento B2B mayor a 15 %',        '{"minDiscountPercent": 15}',  '[{"level":1,"roles":["manager","admin"]}]', false, 10),
  ('customer_credit',       'Límite de crédito B2B',             '{}',                          '[{"level":1,"roles":["admin"]}]',           false, 10),
  ('sales_order_credit',    'Pedido B2B sobre el crédito',       '{}',                          '[{"level":1,"roles":["manager","admin"]}]', false, 10),
  ('write_off',             'Castigo de cuenta por cobrar',      '{}',                          '[{"level":1,"roles":["admin"]}]',           true,  10),
  ('ecommerce_promotion',   'Promoción con descuento > 30 %',    '{"minDiscountPercent": 30}',  '[{"level":1,"roles":["manager","admin"]}]', false, 10)
) AS v(document_type, name, conditions, levels, requires2fa, priority)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_policies ap WHERE ap.document_type = v.document_type AND ap.name = v.name
);
