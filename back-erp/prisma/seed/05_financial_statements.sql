-- ─────────────────────────────────────────────────────────────────────────────
-- Contabilidad fase B (doc 16 §11): estados financieros PROPUESTOS sobre el PCGE 2019 —
-- situación financiera y resultados por naturaleza y por función—. ⚠️ Validar con el contador: son
-- configuración editable (`PUT /accounting/statement-definitions/:statement`). Cada estado se carga
-- solo si aún no tiene rubros (no pisa cambios). Una cuenta vale con sus subcuentas.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM financial_statement_lines WHERE statement = 'balance_sheet') THEN
    INSERT INTO financial_statement_lines (id, statement, code, name, sort_order, sign, is_hidden) VALUES
      (gen_random_uuid(), 'balance_sheet', 'ACT', 'Total activo', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_C', 'Activo corriente', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_EFE', 'Efectivo y equivalentes de efectivo', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_CXC', 'Cuentas por cobrar comerciales', 20, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_OCXC', 'Otras cuentas por cobrar', 30, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_INV', 'Inventarios', 40, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_NC', 'Activo no corriente', 20, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'ACT_PPE', 'Propiedad, planta y equipo (neto de depreciación)', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAS_PAT', 'Total pasivo y patrimonio', 20, -1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAS', 'Pasivo', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAS_TRI', 'Tributos por pagar', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAS_REM', 'Remuneraciones y participaciones por pagar', 20, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAS_CXP', 'Cuentas por pagar comerciales', 30, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAS_OCXP', 'Otras cuentas por pagar', 40, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAT', 'Patrimonio', 20, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAT_CAP', 'Capital', 10, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAT_ACU', 'Resultados acumulados', 20, 1, false),
      (gen_random_uuid(), 'balance_sheet', 'PAT_EJE', 'Resultado del ejercicio', 30, 1, false);
    UPDATE financial_statement_lines c SET parent_id = p.id
      FROM (VALUES
        ('ACT_C', 'ACT'),
        ('ACT_EFE', 'ACT_C'),
        ('ACT_CXC', 'ACT_C'),
        ('ACT_OCXC', 'ACT_C'),
        ('ACT_INV', 'ACT_C'),
        ('ACT_NC', 'ACT'),
        ('ACT_PPE', 'ACT_NC'),
        ('PAS', 'PAS_PAT'),
        ('PAS_TRI', 'PAS'),
        ('PAS_REM', 'PAS'),
        ('PAS_CXP', 'PAS'),
        ('PAS_OCXP', 'PAS'),
        ('PAT', 'PAS_PAT'),
        ('PAT_CAP', 'PAT'),
        ('PAT_ACU', 'PAT'),
        ('PAT_EJE', 'PAT')
      ) AS t (child, parent)
      JOIN financial_statement_lines p ON p.statement = 'balance_sheet' AND p.code = t.parent
     WHERE c.statement = 'balance_sheet' AND c.code = t.child;
    INSERT INTO account_statement_mappings (id, line_id, account_code, sign)
    SELECT gen_random_uuid(), l.id, t.account, t.sign
      FROM (VALUES
        ('ACT_EFE', '10', 1),
        ('ACT_CXC', '12', 1),
        ('ACT_OCXC', '16', 1),
        ('ACT_INV', '20', 1),
        ('ACT_INV', '28', 1),
        ('ACT_PPE', '33', 1),
        ('ACT_PPE', '39', 1),
        ('PAS_TRI', '40', -1),
        ('PAS_REM', '41', -1),
        ('PAS_CXP', '42', -1),
        ('PAS_OCXP', '46', -1),
        ('PAT_CAP', '50', -1),
        ('PAT_ACU', '59', -1),
        ('PAT_EJE', '60', -1),
        ('PAT_EJE', '61', -1),
        ('PAT_EJE', '62', -1),
        ('PAT_EJE', '63', -1),
        ('PAT_EJE', '64', -1),
        ('PAT_EJE', '65', -1),
        ('PAT_EJE', '67', -1),
        ('PAT_EJE', '68', -1),
        ('PAT_EJE', '69', -1),
        ('PAT_EJE', '70', -1),
        ('PAT_EJE', '74', -1),
        ('PAT_EJE', '75', -1),
        ('PAT_EJE', '77', -1),
        ('PAT_EJE', '79', -1),
        ('PAT_EJE', '94', -1),
        ('PAT_EJE', '95', -1),
        ('PAT_EJE', '97', -1)
      ) AS t (line, account, sign)
      JOIN financial_statement_lines l ON l.statement = 'balance_sheet' AND l.code = t.line
      JOIN accounts a ON a.code = t.account;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM financial_statement_lines WHERE statement = 'income_nature') THEN
    INSERT INTO financial_statement_lines (id, statement, code, name, sort_order, sign, is_hidden) VALUES
      (gen_random_uuid(), 'income_nature', 'RES', 'Resultado del ejercicio', 10, 1, false),
      (gen_random_uuid(), 'income_nature', 'MC', 'Margen comercial', 10, 1, false),
      (gen_random_uuid(), 'income_nature', 'VTA', 'Ventas netas', 10, 1, false),
      (gen_random_uuid(), 'income_nature', 'CMP', 'Compras y variación de existencias', 20, -1, false),
      (gen_random_uuid(), 'income_nature', 'CMV', 'Costo de ventas', 30, -1, false),
      (gen_random_uuid(), 'income_nature', 'GPE', 'Gastos de personal', 20, -1, false),
      (gen_random_uuid(), 'income_nature', 'SER', 'Servicios prestados por terceros', 30, -1, false),
      (gen_random_uuid(), 'income_nature', 'TRI', 'Tributos', 40, -1, false),
      (gen_random_uuid(), 'income_nature', 'OGG', 'Otros gastos de gestión', 50, -1, false),
      (gen_random_uuid(), 'income_nature', 'VAL', 'Valuación y deterioro de activos y provisiones', 60, -1, false),
      (gen_random_uuid(), 'income_nature', 'OIG', 'Otros ingresos de gestión', 70, 1, false),
      (gen_random_uuid(), 'income_nature', 'IFI', 'Ingresos financieros', 80, 1, false),
      (gen_random_uuid(), 'income_nature', 'GFI', 'Gastos financieros', 90, -1, false),
      (gen_random_uuid(), 'income_nature', 'NO_PRESENTA', 'Cargas imputables (no se presentan por naturaleza)', 90, 1, true);
    UPDATE financial_statement_lines c SET parent_id = p.id
      FROM (VALUES
        ('MC', 'RES'),
        ('VTA', 'MC'),
        ('CMP', 'MC'),
        ('CMV', 'MC'),
        ('GPE', 'RES'),
        ('SER', 'RES'),
        ('TRI', 'RES'),
        ('OGG', 'RES'),
        ('VAL', 'RES'),
        ('OIG', 'RES'),
        ('IFI', 'RES'),
        ('GFI', 'RES')
      ) AS t (child, parent)
      JOIN financial_statement_lines p ON p.statement = 'income_nature' AND p.code = t.parent
     WHERE c.statement = 'income_nature' AND c.code = t.child;
    INSERT INTO account_statement_mappings (id, line_id, account_code, sign)
    SELECT gen_random_uuid(), l.id, t.account, t.sign
      FROM (VALUES
        ('VTA', '70', -1),
        ('VTA', '74', -1),
        ('CMP', '60', 1),
        ('CMP', '61', 1),
        ('CMV', '69', 1),
        ('GPE', '62', 1),
        ('SER', '63', 1),
        ('TRI', '64', 1),
        ('OGG', '65', 1),
        ('VAL', '68', 1),
        ('OIG', '75', -1),
        ('IFI', '77', -1),
        ('GFI', '67', 1),
        ('NO_PRESENTA', '79', 1)
      ) AS t (line, account, sign)
      JOIN financial_statement_lines l ON l.statement = 'income_nature' AND l.code = t.line
      JOIN accounts a ON a.code = t.account;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM financial_statement_lines WHERE statement = 'income_function') THEN
    INSERT INTO financial_statement_lines (id, statement, code, name, sort_order, sign, is_hidden) VALUES
      (gen_random_uuid(), 'income_function', 'RES', 'Resultado del ejercicio', 10, 1, false),
      (gen_random_uuid(), 'income_function', 'UB', 'Utilidad bruta', 10, 1, false),
      (gen_random_uuid(), 'income_function', 'VTA', 'Ventas netas', 10, 1, false),
      (gen_random_uuid(), 'income_function', 'CMV', 'Costo de ventas', 20, -1, false),
      (gen_random_uuid(), 'income_function', 'GAD', 'Gastos de administración', 20, -1, false),
      (gen_random_uuid(), 'income_function', 'GVT', 'Gastos de ventas', 30, -1, false),
      (gen_random_uuid(), 'income_function', 'OIG', 'Otros ingresos de gestión', 40, 1, false),
      (gen_random_uuid(), 'income_function', 'IFI', 'Ingresos financieros', 50, 1, false),
      (gen_random_uuid(), 'income_function', 'GFI', 'Gastos financieros', 60, -1, false),
      (gen_random_uuid(), 'income_function', 'NO_PRESENTA', 'Gastos por naturaleza y cargas imputables (se presentan por destino)', 90, 1, true);
    UPDATE financial_statement_lines c SET parent_id = p.id
      FROM (VALUES
        ('UB', 'RES'),
        ('VTA', 'UB'),
        ('CMV', 'UB'),
        ('GAD', 'RES'),
        ('GVT', 'RES'),
        ('OIG', 'RES'),
        ('IFI', 'RES'),
        ('GFI', 'RES')
      ) AS t (child, parent)
      JOIN financial_statement_lines p ON p.statement = 'income_function' AND p.code = t.parent
     WHERE c.statement = 'income_function' AND c.code = t.child;
    INSERT INTO account_statement_mappings (id, line_id, account_code, sign)
    SELECT gen_random_uuid(), l.id, t.account, t.sign
      FROM (VALUES
        ('VTA', '70', -1),
        ('VTA', '74', -1),
        ('CMV', '69', 1),
        ('GAD', '94', 1),
        ('GVT', '95', 1),
        ('OIG', '75', -1),
        ('IFI', '77', -1),
        ('GFI', '97', 1),
        ('NO_PRESENTA', '60', 1),
        ('NO_PRESENTA', '61', 1),
        ('NO_PRESENTA', '62', 1),
        ('NO_PRESENTA', '63', 1),
        ('NO_PRESENTA', '64', 1),
        ('NO_PRESENTA', '65', 1),
        ('NO_PRESENTA', '67', 1),
        ('NO_PRESENTA', '68', 1),
        ('NO_PRESENTA', '79', 1)
      ) AS t (line, account, sign)
      JOIN financial_statement_lines l ON l.statement = 'income_function' AND l.code = t.line
      JOIN accounts a ON a.code = t.account;
  END IF;
END $$;
