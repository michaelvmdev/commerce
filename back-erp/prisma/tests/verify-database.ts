/**
 * Verificación de la base de datos SIN Docker: aplica todas las migraciones y las
 * semillas (dos veces, para probar idempotencia) en PostgreSQL real compilado a WASM
 * (PGlite) y ejecuta casos que DEBEN pasar o DEBEN fallar por una regla de integridad.
 * Cada caso corre en una transacción que se revierte.
 * Uso: pnpm db:verify
 */
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Db = PGlite;
type Case = { name: string; expect: 'ok' | RegExp; run: (db: Db) => Promise<void> };

const prismaDir = join(__dirname, '..');

async function setup(): Promise<Db> {
  const db = new PGlite();
  const migrationsDir = join(prismaDir, 'migrations');
  const migrations = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const name of migrations) {
    await db.exec(readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8'));
  }
  const seedDir = join(prismaDir, 'seed');
  const seeds = readdirSync(seedDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (let round = 0; round < 2; round++) {
    for (const file of seeds) await db.exec(readFileSync(join(seedDir, file), 'utf8'));
  }
  console.log(`Migraciones aplicadas: ${migrations.join(', ')}`);
  console.log(`Semillas aplicadas dos veces: ${seeds.join(', ')}\n`);
  return db;
}

async function one<T = Record<string, unknown>>(db: Db, sql: string): Promise<T> {
  const result = await db.query<T>(sql);
  return result.rows[0] as T;
}

function assertEqual(actual: unknown, expected: unknown, what: string): void {
  if (String(actual) !== String(expected))
    throw new Error(`${what}: esperado ${expected}, obtenido ${actual}`);
}

// ─── Fixtures (dentro de la transacción de cada caso) ───────────────────────
const VARIANT = `
  INSERT INTO products (id, name) VALUES ('00000000-0000-7000-8000-000000000010', 'Polo básico');
  INSERT INTO variants (id, product_id, sku, name)
  VALUES ('00000000-0000-7000-8000-000000000011', '00000000-0000-7000-8000-000000000010', 'POLO-ROJ-M', 'Polo básico rojo M');`;

const MARKETPLACE = `
  INSERT INTO marketplace_accounts (id, code, name, provider)
    VALUES ('00000000-0000-7000-8000-000000000901', 'FAL', 'Falabella', 'fake');
  INSERT INTO marketplace_orders (id, account_id, external_order_id, source, payload, placed_at, total_cents)
    VALUES ('00000000-0000-7000-8000-000000000902', '00000000-0000-7000-8000-000000000901', 'ORD-1', 'api', '{}', now(), 5000);`;

const STATEMENT = `
  INSERT INTO company_bank_accounts (id, bank_name, currency, account_number) VALUES ('00000000-0000-7000-8000-000000000801', 'BCP', 'PEN', '191-0000001-0-01');
  INSERT INTO bank_statements (id, company_bank_account_id, period_from, period_to, opening_balance_cents, closing_balance_cents, imported_by_user_id)
    VALUES ('00000000-0000-7000-8000-000000000810', '00000000-0000-7000-8000-000000000801', '2026-12-01', '2026-12-15', 100000, 140000, gen_random_uuid());
  INSERT INTO bank_statement_lines (id, statement_id, line_date, description, amount_cents) VALUES
    ('00000000-0000-7000-8000-000000000811', '00000000-0000-7000-8000-000000000810', '2026-12-05', 'TRANSF PROVEEDOR', -10000),
    ('00000000-0000-7000-8000-000000000812', '00000000-0000-7000-8000-000000000810', '2026-12-06', 'ABONO CULQI', 50000);`;

const WAREHOUSE = `(SELECT id FROM warehouses WHERE code = 'ALM01')`;
const GENERAL = `(SELECT l.id FROM locations l JOIN warehouses w ON w.id = l.warehouse_id WHERE w.code = 'ALM01' AND l.code = 'GENERAL')`;
const POS = `
  INSERT INTO pos_registers (id, code, name, warehouse_id)
    VALUES ('00000000-0000-7000-8000-000000000a01', 'MIR01', 'Caja 1', ${WAREHOUSE});
  INSERT INTO pos_sessions (id, number, register_id, cashier_user_id, cashier_name, previous_cash_cents, opening_float_cents, opened_at)
    VALUES ('00000000-0000-7000-8000-000000000a02', 'TUR-000001', '00000000-0000-7000-8000-000000000a01', gen_random_uuid(), 'Ana', 0, 0, now());
  INSERT INTO pos_cash_movements (id, session_id, kind, amount_cents, reason, created_by_user_id)
    VALUES ('00000000-0000-7000-8000-000000000a03', '00000000-0000-7000-8000-000000000a02', 'pay_in', 1000, 'Sencillo', gen_random_uuid());`;

const IMPORT = `
  INSERT INTO suppliers (id, document_type, document_number, legal_name, kind, country)
    VALUES ('00000000-0000-7000-8000-000000000b00', 'foreign_tax_id', '91440300MA5', 'Shenzhen Toys', 'non_domiciled', 'CN');
  INSERT INTO import_files (id, number, supplier_id, warehouse_id, transport_mode, created_by_user_id)
    VALUES ('00000000-0000-7000-8000-000000000b01', 'IMP-000001', '00000000-0000-7000-8000-000000000b00', ${WAREHOUSE}, 'sea', gen_random_uuid());
  INSERT INTO customs_declarations (id, import_file_id, number, declared_on, exchange_rate, fob_usd_cents, ad_valorem_cents, igv_cents, total_cents, created_by_user_id)
    VALUES ('00000000-0000-7000-8000-000000000b02', '00000000-0000-7000-8000-000000000b01', '118-2026-10-000001', '2026-12-20', 3.75, 10000, 2500, 7500, 10000, gen_random_uuid());
  INSERT INTO import_costs (id, import_file_id, concept, description, customs_declaration_id, currency, amount_cents, amount_pen_cents, basis, created_by_user_id)
    VALUES ('00000000-0000-7000-8000-000000000b03', '00000000-0000-7000-8000-000000000b01', 'customs_duties', 'Derechos de la DAM', '00000000-0000-7000-8000-000000000b02', 'PEN', 2500, 2500, 'value', gen_random_uuid());`;

const QUOTE = `
  INSERT INTO customers (id, kind, document_type, document_number, name)
    VALUES ('00000000-0000-7000-8000-000000000a01', 'b2b', 'ruc', '20100070970', 'Distribuidora Andina S.A.C.');
  INSERT INTO quotes (id, number, customer_id, valid_until, subtotal_cents, discount_cents, tax_cents, total_cents)
    VALUES ('00000000-0000-7000-8000-000000000a02', 'COT-000001', '00000000-0000-7000-8000-000000000a01', '2027-01-20', 11800, 1180, 1620, 10620);
  INSERT INTO quote_lines (id, quote_id, line_number, variant_id, description, quantity, list_unit_price_cents, discount_percent, unit_price_cents, total_cents, tax_cents)
    VALUES ('00000000-0000-7000-8000-000000000a03', '00000000-0000-7000-8000-000000000a02', 1, '00000000-0000-7000-8000-000000000011', 'Polo', 1, 11800, 10, 10620, 10620, 1620);`;

const B2B_INVOICE = `
  INSERT INTO customers (id, kind, document_type, document_number, name)
    VALUES ('00000000-0000-7000-8000-000000000b01', 'b2b', 'ruc', '20131312955', 'Comercial Sur S.A.C.');
  INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date, customer_doc_type, customer_doc_number,
                        customer_name, customer_id, taxable_base_cents, igv_cents, total_cents, payment_form, net_pending_cents)
  VALUES ('00000000-0000-7000-8000-000000000b02', 'factura', '01', 'F002', 1, '2026-12-01', 'ruc', '20131312955',
          'Comercial Sur S.A.C.', '00000000-0000-7000-8000-000000000b01', 100000, 18000, 118000, 'credito', 118000);
  INSERT INTO invoice_installments (id, invoice_id, installment_number, due_date, amount_cents)
    VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b02', 1, '2026-12-31', 118000);
  UPDATE invoices SET status = 'queued' WHERE id = '00000000-0000-7000-8000-000000000b02';
  INSERT INTO receivables (id, debtor_kind, customer_id, invoice_id, total_cents, balance_cents, due_date)
    VALUES ('00000000-0000-7000-8000-000000000b03', 'customer', '00000000-0000-7000-8000-000000000b01',
            '00000000-0000-7000-8000-000000000b02', 118000, 118000, '2026-12-31');
  INSERT INTO receivable_installments (id, receivable_id, installment_number, due_date, amount_cents)
    VALUES ('00000000-0000-7000-8000-000000000b04', '00000000-0000-7000-8000-000000000b03', 1, '2026-12-31', 118000);`;

const RECEIPT = `
  INSERT INTO customer_receipts (id, number, customer_id, medium, operation_number, receipt_date, amount_cents, status)
    VALUES ('00000000-0000-7000-8000-000000000b05', 'COB-000001', '00000000-0000-7000-8000-000000000b01', 'transfer',
            'OP-1', '2027-01-05', 50000, 'identified');`;

const MANUAL = '00000000-0000-7000-8000-000000000901';
const manualEntry = (kind = `'manual'`, journal = `'GEN'`, date = `'2026-12-31'`) => `
  INSERT INTO manual_journal_entries (id, kind, journal_code, entry_date, description, total_cents, lines, created_by_user_id)
  VALUES ('${MANUAL}', ${kind}, ${journal}, ${date}, 'Provisión de vacaciones', 500, '[{}, {}]',
          (SELECT id FROM users ORDER BY id LIMIT 1));`;

const DEC_2026 = `(SELECT id FROM accounting_periods WHERE fiscal_year = 2026 AND month = 12)`;
const JAN_2026 = `(SELECT id FROM accounting_periods WHERE fiscal_year = 2026 AND month = 1)`;

const ACCOUNTS = `
  INSERT INTO accounts (code, name, parent_code, level, element, nature, type, is_postable) VALUES
    ('1041', 'Cuentas corrientes operativas', '10', 3, 1, 'debit',  'asset',  true),
    ('7011', 'Mercaderías – venta local',     '70', 3, 7, 'credit', 'income', true)
  ON CONFLICT (code) DO NOTHING;`;

const entry = (id: string, period: string, number: number) => `
  INSERT INTO journal_entries (id, period_id, journal_code, entry_number, cuo, entry_date, description)
  VALUES ('${id}', ${period}, 'VEN', ${number}, 'M${number}', '2026-12-01', 'Venta de prueba');`;

const line = (entryId: string, n: number, account: string, debit: number, credit: number) => `
  INSERT INTO journal_entry_lines (id, entry_id, line_number, account_code, debit_cents, credit_cents)
  VALUES (gen_random_uuid(), '${entryId}', ${n}, '${account}', ${debit}, ${credit});`;

const E1 = '00000000-0000-7000-8000-000000000100';
const E2 = '00000000-0000-7000-8000-000000000101';

const BALANCED_POSTED =
  ACCOUNTS +
  entry(E1, DEC_2026, 1) +
  line(E1, 1, '1041', 11800, 0) +
  line(E1, 2, '7011', 0, 11800) +
  `UPDATE journal_entries SET status = 'posted' WHERE id = '${E1}';`;

const USERS = `
  INSERT INTO users (id, email, full_name) VALUES
    ('00000000-0000-7000-8000-000000000201', 'compras@example.com', 'Compras'),
    ('00000000-0000-7000-8000-000000000202', 'gerente@example.com', 'Gerente');
  INSERT INTO approval_requests (id, system, document_type, document_id, summary, requested_by_user_id, levels)
  VALUES ('00000000-0000-7000-8000-000000000210', 'erp', 'purchase_order', 'OC-0001', '{}', '00000000-0000-7000-8000-000000000201',
          '[{"level":1,"roles":["manager"]}]');`;
const DECISION_BY_MANAGER = `
  INSERT INTO approval_decisions (id, request_id, level, decided_by_user_id, decision)
  VALUES ('00000000-0000-7000-8000-000000000220', '00000000-0000-7000-8000-000000000210', 1, '00000000-0000-7000-8000-000000000202', 'approved');`;

const INVOICE_SENT = `
  INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date, customer_doc_type, customer_doc_number,
                        customer_name, taxable_base_cents, igv_cents, total_cents, status, sent_at)
  VALUES ('00000000-0000-7000-8000-000000000300', 'boleta', '03', 'B001', 1, '2026-12-01', 'dni', '12345678',
          'Ana Pérez', 10000, 1800, 11800, 'sent', now());`;

const RETURN_RECEIPT = `
  INSERT INTO sales_orders (id, number, channel, status)
    VALUES ('00000000-0000-7000-8000-000000000601', 'WEB-9', 'ecommerce', 'shipped');
  INSERT INTO sales_order_lines (id, sales_order_id, line_number, variant_id, sku, description, quantity,
                                 quantity_shipped, unit_price_cents, total_cents)
    VALUES ('00000000-0000-7000-8000-000000000602', '00000000-0000-7000-8000-000000000601', 1,
            '00000000-0000-7000-8000-000000000011', 'POLO-ROJ-M', 'Polo', 2, 2, 4990, 9980);
  INSERT INTO return_receipts (id, number, external_return_id, external_order_id, external_return_number, reason_code,
                               reason_name, reason_restockable, reason_is_defect, customer_name, customer_email,
                               sales_order_id, warehouse_id, approved_at)
    VALUES ('00000000-0000-7000-8000-000000000603', 'DEV-1', 'ret-1', 'order-1', 1, 'size_fit', 'Talla', true, false,
            'Ana Pérez', 'ana@example.com', '00000000-0000-7000-8000-000000000601', ${WAREHOUSE}, now());`;

const returnItem = (fields: string, values: string) => `
  INSERT INTO return_receipt_items (id, receipt_id, sales_order_line_id, external_line_id, variant_id, sku, product_name,
                                    quantity${fields})
    VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000603', '00000000-0000-7000-8000-000000000602', 'l-1',
            '00000000-0000-7000-8000-000000000011', 'POLO-ROJ-M', 'Polo', 1${values});`;

const RECEIVABLE = `
  INSERT INTO receivables (id, debtor_kind, psp_provider, external_charge_id, total_cents, credited_cents,
                           paid_cents, balance_cents, status, charged_at)
    VALUES ('00000000-0000-7000-8000-000000000701', 'psp', 'culqi', 'chr_1', 10000, 0, 0, 10000, 'open', now());`;

const credit = (externalId: string, kind = 'refund', amount = 1000) => `
  INSERT INTO receivable_credits (id, receivable_id, kind, external_id, amount_cents, occurred_at)
    VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000701', '${kind}', '${externalId}', ${amount}, now());`;

const cases: Case[] = [
  {
    name: 'Semillas cargadas e idempotentes',
    expect: 'ok',
    run: async (db) => {
      assertEqual((await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM roles')).n, 13, 'roles');
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM permissions')).n,
        65,
        'permisos',
      );
      assertEqual(
        (
          await one<{ n: number }>(
            db,
            "SELECT count(*)::int AS n FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.code = 'admin'",
          )
        ).n,
        65,
        'permisos del admin',
      );
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM accounting_periods')).n,
        28,
        'periodos contables',
      );
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM approval_policies')).n,
        12,
        'políticas de aprobación',
      );
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM locations WHERE is_default')).n,
        1,
        'ubicación por defecto',
      );
    },
  },
  {
    name: 'Stock negativo → rechazado',
    expect: /ck_stock_balances_non_negative/,
    run: async (db) => {
      await db.exec(VARIANT);
      await db.exec(`INSERT INTO stock_balances (id, variant_id, warehouse_id, location_id, quantity)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', ${WAREHOUSE}, ${GENERAL}, -1);`);
    },
  },
  {
    name: 'Saldo duplicado del mismo SKU/ubicación/estado sin lote → rechazado',
    expect: /stock_balances_no_lot_key/,
    run: async (db) => {
      await db.exec(VARIANT);
      await db.exec(`INSERT INTO stock_balances (id, variant_id, warehouse_id, location_id, quantity)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', ${WAREHOUSE}, ${GENERAL}, 5);
        INSERT INTO stock_balances (id, variant_id, warehouse_id, location_id, quantity)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', ${WAREHOUSE}, ${GENERAL}, 3);`);
    },
  },
  {
    name: 'Mismo SKU/ubicación con dos lotes distintos → permitido',
    expect: 'ok',
    run: async (db) => {
      await db.exec(VARIANT);
      await db.exec(`INSERT INTO lots (id, variant_id, lot_number) VALUES
          ('00000000-0000-7000-8000-000000000021', '00000000-0000-7000-8000-000000000011', 'L-001'),
          ('00000000-0000-7000-8000-000000000022', '00000000-0000-7000-8000-000000000011', 'L-002');
        INSERT INTO stock_balances (id, variant_id, warehouse_id, location_id, lot_id, quantity) VALUES
          (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', ${WAREHOUSE}, ${GENERAL}, '00000000-0000-7000-8000-000000000021', 5),
          (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', ${WAREHOUSE}, ${GENERAL}, '00000000-0000-7000-8000-000000000022', 3);`);
    },
  },
  {
    name: 'Reservar más de lo disponible en el almacén → rechazado',
    expect: /ck_warehouse_stocks_reserved_le_available/,
    run: async (db) => {
      await db.exec(VARIANT);
      await db.exec(`INSERT INTO warehouse_stocks (variant_id, warehouse_id, on_hand, blocked, reserved)
        VALUES ('00000000-0000-7000-8000-000000000011', ${WAREHOUSE}, 10, 2, 9);`);
    },
  },
  {
    name: 'Editar un movimiento de stock → rechazado (ledger inmutable)',
    expect: /solo inserción/,
    run: async (db) => {
      await db.exec(VARIANT);
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status, posted_at)
          VALUES ('00000000-0000-7000-8000-000000000030', 'INV-0001', 'initial_balance', 'posted', now());
        INSERT INTO stock_movements (id, document_id, variant_id, warehouse_id, location_id, direction, quantity, unit_cost, total_cost_cents, occurred_at)
          VALUES ('00000000-0000-7000-8000-000000000031', '00000000-0000-7000-8000-000000000030', '00000000-0000-7000-8000-000000000011',
                  ${WAREHOUSE}, ${GENERAL}, 'in', 10, 12.5, 12500, now());
        UPDATE stock_movements SET quantity = 11 WHERE id = '00000000-0000-7000-8000-000000000031';`);
    },
  },
  {
    name: 'Documento de inventario contabilizado sin fecha de contabilización → rechazado',
    expect: /ck_inventory_documents_state/,
    run: async (db) => {
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status)
        VALUES (gen_random_uuid(), 'INV-0002', 'shrinkage', 'posted');`);
    },
  },
  {
    name: 'Modificar un documento de inventario contabilizado → rechazado',
    expect: /ya está posted/,
    run: async (db) => {
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status, posted_at)
          VALUES ('00000000-0000-7000-8000-000000000032', 'INV-0003', 'shrinkage', 'posted', now());
        UPDATE inventory_documents SET notes = 'otra' WHERE id = '00000000-0000-7000-8000-000000000032';`);
    },
  },
  {
    name: 'Ajuste pendiente se contabiliza en una sola actualización',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status)
          VALUES ('00000000-0000-7000-8000-000000000033', 'INV-0004', 'shrinkage', 'pending_approval');
        UPDATE inventory_documents SET status = 'posted', posted_at = now() WHERE id = '00000000-0000-7000-8000-000000000033';`);
      const row = await one<{ status: string }>(
        db,
        `SELECT status FROM inventory_documents WHERE id = '00000000-0000-7000-8000-000000000033'`,
      );
      assertEqual(row.status, 'posted', 'estado');
    },
  },
  {
    name: 'Borrar un documento de inventario → rechazado',
    expect: /no se borran/,
    run: async (db) => {
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status)
          VALUES ('00000000-0000-7000-8000-000000000034', 'INV-0005', 'shrinkage', 'pending_approval');
        DELETE FROM inventory_documents WHERE id = '00000000-0000-7000-8000-000000000034';`);
    },
  },
  {
    name: 'Reserva de red pendiente sin vencimiento → rechazada',
    expect: /ck_stock_reservations_soft_expiry/,
    run: async (db) => {
      await db.exec(VARIANT);
      await db.exec(`INSERT INTO stock_reservations (id, variant_id, quantity, status, external_order_id, external_order_line_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', 1, 'soft', 'o-1', 'l-1');`);
    },
  },
  {
    name: 'Segunda ubicación por defecto en el mismo almacén → rechazada',
    expect: /locations_one_default_per_warehouse_key/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO locations (id, warehouse_id, code, is_default) VALUES (gen_random_uuid(), ${WAREHOUSE}, 'OTRA', true);`,
      );
    },
  },
  {
    name: 'Segunda empresa (id ≠ 1) → rechazada',
    expect: /ck_company_singleton/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO company (id, ruc, legal_name, fiscal_address) VALUES (2, '20123456789', 'Otra SAC', 'Lima');`,
      );
    },
  },
  {
    name: 'Asiento balanceado se contabiliza y calcula totales',
    expect: 'ok',
    run: async (db) => {
      await db.exec(BALANCED_POSTED);
      const row = await one<{ status: string; total_debit_cents: string; posted_at: string | null }>(
        db,
        `SELECT status, total_debit_cents::text, posted_at FROM journal_entries WHERE id = '${E1}'`,
      );
      assertEqual(row.status, 'posted', 'estado');
      assertEqual(row.total_debit_cents, '11800', 'total debe');
      if (!row.posted_at) throw new Error('posted_at vacío');
    },
  },
  {
    name: 'Asiento que no cuadra → no se puede contabilizar',
    expect: /no cuadra/,
    run: async (db) => {
      await db.exec(
        ACCOUNTS +
          entry(E1, DEC_2026, 1) +
          line(E1, 1, '1041', 11800, 0) +
          line(E1, 2, '7011', 0, 11000) +
          `UPDATE journal_entries SET status = 'posted' WHERE id = '${E1}';`,
      );
    },
  },
  {
    name: 'Línea con debe y haber a la vez → rechazada',
    expect: /ck_journal_entry_lines_amounts/,
    run: async (db) => {
      await db.exec(ACCOUNTS + entry(E1, DEC_2026, 1) + line(E1, 1, '1041', 100, 100));
    },
  },
  {
    name: 'Editar un asiento contabilizado → rechazado',
    expect: /inmutable/,
    run: async (db) => {
      await db.exec(
        BALANCED_POSTED + `UPDATE journal_entries SET description = 'cambio' WHERE id = '${E1}';`,
      );
    },
  },
  {
    name: 'Agregar líneas a un asiento contabilizado → rechazado',
    expect: /no pueden modificarse/,
    run: async (db) => {
      await db.exec(BALANCED_POSTED + line(E1, 3, '1041', 1, 0));
    },
  },
  {
    name: 'Eliminar un asiento contabilizado → rechazado',
    expect: /extorno/,
    run: async (db) => {
      await db.exec(BALANCED_POSTED + `DELETE FROM journal_entries WHERE id = '${E1}';`);
    },
  },
  {
    name: 'Marcar un asiento extornado sin su extorno → rechazado',
    expect: /con su extorno contabilizado/,
    run: async (db) => {
      await db.exec(BALANCED_POSTED + `UPDATE journal_entries SET status = 'reversed' WHERE id = '${E1}';`);
    },
  },
  {
    name: 'Extorno contabilizado y original marcado extornado → permitido',
    expect: 'ok',
    run: async (db) => {
      await db.exec(
        BALANCED_POSTED +
          entry(E2, DEC_2026, 2) +
          `UPDATE journal_entries SET reversal_of_id = '${E1}' WHERE id = '${E2}';` +
          line(E2, 1, '7011', 11800, 0) +
          line(E2, 2, '1041', 0, 11800) +
          `UPDATE journal_entries SET status = 'posted' WHERE id = '${E2}';` +
          `UPDATE journal_entries SET status = 'reversed' WHERE id = '${E1}';`,
      );
    },
  },
  {
    name: 'Extornar un asiento en borrador → rechazado',
    expect: /Solo se extorna un asiento contabilizado/,
    run: async (db) => {
      await db.exec(
        ACCOUNTS +
          entry(E1, DEC_2026, 1) +
          entry(E2, DEC_2026, 2) +
          `UPDATE journal_entries SET reversal_of_id = '${E1}' WHERE id = '${E2}';`,
      );
    },
  },
  {
    name: 'Línea en una cuenta no imputable → rechazada',
    expect: /no es imputable/,
    run: async (db) => {
      await db.exec(ACCOUNTS + entry(E1, DEC_2026, 1) + line(E1, 1, '10', 100, 0));
    },
  },
  {
    name: 'Quitar imputable a una cuenta con asientos → rechazado',
    expect: /debe seguir siendo imputable/,
    run: async (db) => {
      await db.exec(BALANCED_POSTED + `UPDATE accounts SET is_postable = false WHERE code = '1041';`);
    },
  },
  {
    name: 'Dos asientos automáticos vigentes del mismo documento → rechazado',
    expect: /journal_entries_automatic_source_key/,
    run: async (db) => {
      const automatic = (id: string, n: number) => `
        INSERT INTO journal_entries (id, period_id, journal_code, entry_number, cuo, entry_date, description, is_automatic, source_type, source_id)
        VALUES ('${id}', ${DEC_2026}, 'VEN', ${n}, 'A${n}', '2026-12-01', 'Venta', true, 'invoice', '00000000-0000-7000-8000-000000000999');`;
      await db.exec(automatic(E1, 1) + automatic(E2, 2));
    },
  },
  {
    name: 'Contabilizar en un periodo cerrado → rechazado',
    expect: /periodo cerrado/,
    run: async (db) => {
      await db.exec(
        `UPDATE accounting_periods SET status = 'closed', closed_at = now() WHERE fiscal_year = 2026 AND month = 1;`,
      );
      await db.exec(
        ACCOUNTS +
          entry(E1, JAN_2026, 1) +
          line(E1, 1, '1041', 500, 0) +
          line(E1, 2, '7011', 0, 500) +
          `UPDATE journal_entries SET status = 'posted' WHERE id = '${E1}';`,
      );
    },
  },
  {
    name: 'Aprobar la propia solicitud → rechazado (separación de funciones)',
    expect: /Separación de funciones/,
    run: async (db) => {
      await db.exec(
        USERS +
          `INSERT INTO approval_decisions (id, request_id, level, decided_by_user_id, decision)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000210', 1, '00000000-0000-7000-8000-000000000201', 'approved');`,
      );
    },
  },
  {
    name: 'Aprobación por otro usuario → permitida',
    expect: 'ok',
    run: async (db) => {
      await db.exec(
        USERS +
          `INSERT INTO approval_decisions (id, request_id, level, decided_by_user_id, decision)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000210', 1, '00000000-0000-7000-8000-000000000202', 'approved');`,
      );
    },
  },
  {
    name: 'Decidir un nivel que no es el actual → rechazado',
    expect: /nivel actual/,
    run: async (db) => {
      await db.exec(
        USERS +
          `INSERT INTO approval_decisions (id, request_id, level, decided_by_user_id, decision)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000210', 2, '00000000-0000-7000-8000-000000000202', 'approved');`,
      );
    },
  },
  {
    name: 'Decidir una solicitud ya aprobada → rechazado',
    expect: /pendiente/,
    run: async (db) => {
      await db.exec(
        USERS +
          DECISION_BY_MANAGER +
          `UPDATE approval_requests SET status = 'approved', decided_at = now() WHERE id = '00000000-0000-7000-8000-000000000210';
           INSERT INTO users (id, email, full_name) VALUES ('00000000-0000-7000-8000-000000000203', 'admin@example.com', 'Admin');
           INSERT INTO approval_decisions (id, request_id, level, decided_by_user_id, decision)
           VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000210', 1, '00000000-0000-7000-8000-000000000203', 'approved');`,
      );
    },
  },
  {
    name: 'Editar o borrar una decisión → rechazado (solo inserción)',
    expect: /no se modifican ni se borran/,
    run: async (db) => {
      await db.exec(
        USERS +
          DECISION_BY_MANAGER +
          `UPDATE approval_decisions SET comment = 'cambiado' WHERE id = '00000000-0000-7000-8000-000000000220';`,
      );
    },
  },
  {
    name: 'Dos solicitudes pendientes del mismo documento → rechazado',
    expect: /approval_requests_one_pending_idx/,
    run: async (db) => {
      await db.exec(
        USERS +
          `INSERT INTO approval_requests (id, system, document_type, document_id, summary, requested_by_user_id, levels)
           VALUES (gen_random_uuid(), 'erp', 'purchase_order', 'OC-0001', '{}', '00000000-0000-7000-8000-000000000201',
                   '[{"level":1,"roles":["admin"]}]');`,
      );
    },
  },
  {
    name: 'Solicitud aprobada sin fecha de decisión o pendiente sin niveles → rechazada',
    expect: /ck_approval_requests/,
    run: async (db) => {
      await db.exec(
        USERS +
          `UPDATE approval_requests SET status = 'approved' WHERE id = '00000000-0000-7000-8000-000000000210';`,
      );
    },
  },
  {
    name: 'Política de aprobación sin niveles → rechazada',
    expect: /ck_approval_policies/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO approval_policies (id, document_type, name, levels) VALUES (gen_random_uuid(), 'x_doc', 'Sin niveles', '[]');`,
      );
    },
  },
  {
    name: 'Cambiar el monto de un comprobante ya enviado → rechazado',
    expect: /inmutables/,
    run: async (db) => {
      await db.exec(
        INVOICE_SENT +
          `UPDATE invoices SET total_cents = 1 WHERE id = '00000000-0000-7000-8000-000000000300';`,
      );
    },
  },
  {
    name: 'Actualizar el estado SUNAT de un comprobante enviado → permitido',
    expect: 'ok',
    run: async (db) => {
      await db.exec(
        INVOICE_SENT +
          `UPDATE invoices SET status = 'accepted', accepted_at = now() WHERE id = '00000000-0000-7000-8000-000000000300';`,
      );
    },
  },
  {
    name: 'Pedido de venta anulado sin fecha de anulación → rechazado',
    expect: /ck_sales_orders_cancelled/,
    run: async (db) => {
      await db.exec(`INSERT INTO sales_orders (id, number, channel, status)
        VALUES (gen_random_uuid(), 'WEB-1', 'ecommerce', 'cancelled');`);
    },
  },
  {
    name: 'Despacho despachado sin fecha de despacho → rechazado',
    expect: /ck_shipments_dispatched/,
    run: async (db) => {
      await db.exec(`INSERT INTO sales_orders (id, number, channel, status)
          VALUES ('00000000-0000-7000-8000-000000000501', 'WEB-2', 'ecommerce', 'approved');
        INSERT INTO shipments (id, number, sales_order_id, warehouse_id, status)
          VALUES (gen_random_uuid(), 'WEB-2-1', '00000000-0000-7000-8000-000000000501', ${WAREHOUSE}, 'dispatched');`);
    },
  },
  {
    name: 'Despacho entregado antes de despacharse → rechazado',
    expect: /ck_shipments_delivered/,
    run: async (db) => {
      await db.exec(`INSERT INTO sales_orders (id, number, channel, status)
          VALUES ('00000000-0000-7000-8000-000000000502', 'WEB-3', 'ecommerce', 'shipped');
        INSERT INTO shipments (id, number, sales_order_id, warehouse_id, status, dispatched_at, delivered_at)
          VALUES (gen_random_uuid(), 'WEB-3-1', '00000000-0000-7000-8000-000000000502', ${WAREHOUSE}, 'delivered',
            '2026-12-18T10:00:00Z', '2026-12-17T10:00:00Z');`);
    },
  },
  {
    name: 'Courier con enlace de seguimiento sin {tracking} → rechazado',
    expect: /ck_carriers_tracking_url_template/,
    run: async (db) => {
      await db.exec(`INSERT INTO carriers (id, code, name, tracking_url_template)
        VALUES (gen_random_uuid(), 'OLVA', 'Olva Courier', 'https://tracking.example/');`);
    },
  },
  {
    name: 'Nota de crédito sin comprobante de referencia → rechazada',
    expect: /ck_invoices_note_reference/,
    run: async (db) => {
      await db.exec(`INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date, customer_doc_type, customer_doc_number, customer_name, unaffected_cents, total_cents, note_reason_code, note_reason)
        VALUES (gen_random_uuid(), 'nota_credito', '07', 'BC01', 1, '2026-12-01', 'dni', '12345678', 'Ana Pérez', 1000, 1000, '01', 'Anulación');`);
    },
  },
  {
    name: 'Notas de crédito por más que el comprobante → rechazadas',
    expect: /superarían el comprobante/,
    run: async (db) => {
      const note = (
        id: number,
        cents: number,
      ) => `INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date,
          customer_doc_type, customer_doc_number, customer_name, taxable_base_cents, total_cents, reference_invoice_id,
          note_reason_code, note_reason)
        VALUES (gen_random_uuid(), 'nota_credito', '07', 'BC01', ${id}, '2026-12-02', 'dni', '12345678', 'Ana Pérez',
          ${cents}, ${cents}, '00000000-0000-7000-8000-000000000300', '07', 'Devolución por ítem');`;
      await db.exec(INVOICE_SENT + note(1, 10000) + note(2, 1801));
    },
  },
  {
    name: 'Comprobante cuyo total no es base + IGV → rechazado',
    expect: /ck_invoices_totals/,
    run: async (db) => {
      await db.exec(`INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date, customer_doc_type, customer_doc_number, customer_name, taxable_base_cents, igv_cents, total_cents)
        VALUES (gen_random_uuid(), 'boleta', '03', 'B001', 9, '2026-12-01', 'dni', '12345678', 'Ana Pérez', 10000, 1800, 12000);`);
    },
  },
  {
    name: 'Devolución con ítem aceptado al stock y revendible → aceptada',
    expect: 'ok',
    run: async (db) => {
      await db.exec(
        VARIANT +
          RETURN_RECEIPT +
          returnItem(', accepted, condition, destination', `, true, 'resellable', 'stock'`) +
          `UPDATE return_receipts SET status = 'inspected', received_at = now(), inspected_at = now(),
             inspected_by_user_id = gen_random_uuid() WHERE id = '00000000-0000-7000-8000-000000000603';`,
      );
    },
  },
  {
    name: 'Devolución inspeccionada sin quién inspeccionó → rechazada',
    expect: /ck_return_receipts_inspected/,
    run: async (db) => {
      await db.exec(
        VARIANT +
          RETURN_RECEIPT +
          `UPDATE return_receipts SET status = 'inspected', received_at = now(), inspected_at = now()
             WHERE id = '00000000-0000-7000-8000-000000000603';`,
      );
    },
  },
  {
    name: 'Devolución con número que no es DEV-n → rechazada',
    expect: /ck_return_receipts_number/,
    run: async (db) => {
      await db.exec(VARIANT + RETURN_RECEIPT.replace("'DEV-1'", "'RMA-1'"));
    },
  },
  {
    name: 'Ítem dañado devuelto al stock vendible → rechazado',
    expect: /ck_return_receipt_items_inspection/,
    run: async (db) => {
      await db.exec(
        VARIANT +
          RETURN_RECEIPT +
          returnItem(', accepted, condition, destination', `, true, 'damaged', 'stock'`),
      );
    },
  },
  {
    name: 'Ítem rechazado con destino → rechazado',
    expect: /ck_return_receipt_items_inspection/,
    run: async (db) => {
      await db.exec(
        VARIANT +
          RETURN_RECEIPT +
          returnItem(', accepted, condition, destination', `, false, 'damaged', 'scrap'`),
      );
    },
  },
  {
    name: 'La misma línea dos veces en una devolución → rechazada',
    expect: /return_receipt_items_line_key/,
    run: async (db) => {
      await db.exec(VARIANT + RETURN_RECEIPT + returnItem('', '') + returnItem('', ''));
    },
  },
  {
    name: 'Dos notas de crédito por el mismo reembolso → rechazadas',
    expect: /invoices_external_reference_key/,
    run: async (db) => {
      const note = (
        n: number,
      ) => `INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date,
          customer_doc_type, customer_doc_number, customer_name, taxable_base_cents, total_cents, reference_invoice_id,
          note_reason_code, note_reason, external_reference)
        VALUES (gen_random_uuid(), 'nota_credito', '07', 'BC01', ${n}, '2026-12-02', 'dni', '12345678', 'Ana Pérez',
          100, 100, '00000000-0000-7000-8000-000000000300', '07', 'Devolución por ítem', 'refund-1');`;
      await db.exec(INVOICE_SENT + note(1) + note(2));
    },
  },
  {
    name: 'Referencia externa en una boleta → rechazada',
    expect: /ck_invoices_external_reference/,
    run: async (db) => {
      await db.exec(`INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date, customer_doc_type, customer_doc_number, customer_name, unaffected_cents, total_cents, external_reference)
        VALUES (gen_random_uuid(), 'boleta', '03', 'B001', 9, '2026-12-01', 'dni', '12345678', 'Ana Pérez', 1000, 1000, 'refund-1');`);
    },
  },
  {
    name: 'Cobro de Culqi reembolsado después de liquidar: saldo negativo permitido',
    expect: 'ok',
    run: async (db) => {
      await db.exec(
        RECEIVABLE +
          credit('refund-1', 'refund', 3000) +
          `UPDATE receivables SET credited_cents = 3000, paid_cents = 10000, balance_cents = -3000,
             status = 'partially_paid' WHERE id = '00000000-0000-7000-8000-000000000701';`,
      );
    },
  },
  {
    name: 'Saldo de la cuenta por cobrar que no cuadra → rechazado',
    expect: /ck_receivables_amounts/,
    run: async (db) => {
      await db.exec(
        RECEIVABLE +
          `UPDATE receivables SET credited_cents = 1000 WHERE id = '00000000-0000-7000-8000-000000000701';`,
      );
    },
  },
  {
    name: 'Cuenta por cobrar a la pasarela sin cargo → rechazada',
    expect: /ck_receivables_psp/,
    run: async (db) => {
      await db.exec(`INSERT INTO receivables (id, debtor_kind, psp_provider, total_cents, balance_cents)
        VALUES (gen_random_uuid(), 'psp', 'culqi', 1000, 1000);`);
    },
  },
  {
    name: 'Reembolso de la pasarela en cero o de otro tipo → rechazado',
    expect: /ck_receivable_credits/,
    run: async (db) => {
      await db.exec(RECEIVABLE + credit('refund-1', 'discount', 100));
    },
  },
  {
    name: 'Contracargo informado por la tienda y su reversión → aceptados',
    expect: 'ok',
    run: async (db) => {
      await db.exec(
        RECEIVABLE +
          credit('dispute:00000000-0000-7000-8000-000000000799', 'chargeback') +
          credit('dispute:00000000-0000-7000-8000-000000000799', 'reversal'),
      );
    },
  },
  {
    name: 'Reversión que no es de un contracargo de la tienda → rechazada',
    expect: /ck_receivable_credits/,
    run: async (db) => {
      await db.exec(RECEIVABLE + credit('culqi:LQ-1:chr_1', 'reversal'));
    },
  },
  {
    name: 'El mismo reembolso dos veces en la cuenta por cobrar → rechazado',
    expect: /receivable_credits_external_key/,
    run: async (db) => {
      await db.exec(RECEIVABLE + credit('refund-1') + credit('refund-1'));
    },
  },
  {
    name: 'Fila de liquidación cruzada sin cuenta por cobrar → rechazada',
    expect: /ck_psp_settlement_items_match/,
    run: async (db) => {
      await db.exec(`INSERT INTO psp_settlements (id, provider, external_id, settlement_date, gross_cents, net_cents)
          VALUES ('00000000-0000-7000-8000-000000000702', 'culqi', 'LQ-2', '2026-12-01', 1000, 1000);
        INSERT INTO psp_settlement_items (id, settlement_id, kind, external_charge_id, amount_cents, matched)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000702', 'charge', 'chr_1', 1000, true);`);
    },
  },
  {
    name: 'Liquidación depositada sin fecha de depósito → rechazada',
    expect: /ck_psp_settlements_deposited/,
    run: async (db) => {
      await db.exec(`INSERT INTO psp_settlements (id, provider, external_id, settlement_date, gross_cents, net_cents, status)
        VALUES (gen_random_uuid(), 'culqi', 'LQ-3', '2026-12-01', 1000, 1000, 'deposited');`);
    },
  },
  {
    name: 'Cierre diario cerrado sin quién lo cerró → rechazado',
    expect: /ck_daily_sales_closings/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO daily_sales_closings (date, status, closed_at) VALUES ('2026-12-01', 'closed', now());`,
      );
    },
  },
  {
    name: 'Liquidación de Culqi cuyo neto no cuadra → rechazada',
    expect: /ck_psp_settlements_net/,
    run: async (db) => {
      await db.exec(`INSERT INTO psp_settlements (id, provider, external_id, settlement_date, gross_cents, fees_cents, fees_tax_cents, net_cents)
        VALUES (gen_random_uuid(), 'culqi', 'LQ-1', '2026-12-01', 11800, 400, 72, 11800);`);
    },
  },
  {
    name: 'Reclamo respondido sin respuesta en el ERP → rechazado',
    expect: /ck_complaint_cases_response/,
    run: async (db) => {
      await db.exec(`INSERT INTO complaint_cases (id, external_complaint_id, code, kind, consumer_name, consumer_email,
          consumer_document_type, consumer_document_number, good_type, good_description, detail, consumer_request,
          response_channel, filed_at, due_at)
        VALUES ('00000000-0000-7000-8000-000000000500', gen_random_uuid(), '2026-000001', 'claim', 'Rosa', 'rosa@example.com',
          'dni', '45678912', 'product', 'Polo', 'Roto', 'Cambio', 'email', now(), '2027-01-08');
        UPDATE complaint_cases SET status = 'answered' WHERE id = '00000000-0000-7000-8000-000000000500';`);
    },
  },
  {
    name: 'Editar el historial de un reclamo → rechazado',
    expect: /no se edita ni se borra/,
    run: async (db) => {
      await db.exec(`INSERT INTO complaint_cases (id, external_complaint_id, code, kind, consumer_name, consumer_email,
          consumer_document_type, consumer_document_number, good_type, good_description, detail, consumer_request,
          response_channel, filed_at, due_at)
        VALUES ('00000000-0000-7000-8000-000000000500', gen_random_uuid(), '2026-000001', 'claim', 'Rosa', 'rosa@example.com',
          'dni', '45678912', 'product', 'Polo', 'Roto', 'Cambio', 'email', now(), '2027-01-08');
        INSERT INTO complaint_actions (id, case_id, action, note)
          VALUES ('00000000-0000-7000-8000-000000000501', '00000000-0000-7000-8000-000000000500', 'status', 'Registrada');
        UPDATE complaint_actions SET note = 'Otra' WHERE id = '00000000-0000-7000-8000-000000000501';`);
    },
  },
  {
    name: 'Nota de un reclamo sin autor → rechazada',
    expect: /ck_complaint_actions/,
    run: async (db) => {
      await db.exec(`INSERT INTO complaint_cases (id, external_complaint_id, code, kind, consumer_name, consumer_email,
          consumer_document_type, consumer_document_number, good_type, good_description, detail, consumer_request,
          response_channel, filed_at, due_at)
        VALUES ('00000000-0000-7000-8000-000000000500', gen_random_uuid(), '2026-000001', 'claim', 'Rosa', 'rosa@example.com',
          'dni', '45678912', 'product', 'Polo', 'Roto', 'Cambio', 'email', now(), '2027-01-08');
        INSERT INTO complaint_actions (id, case_id, action, note)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000500', 'note', 'Llamé');`);
    },
  },
  {
    name: 'Pagar más que el monto de la cuota → rechazado',
    expect: /ck_payable_installments_amounts/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000400', '20100000001', 'Proveedor SAC');
        INSERT INTO payables (id, supplier_id, total_cents, net_to_pay_cents) VALUES ('00000000-0000-7000-8000-000000000401', '00000000-0000-7000-8000-000000000400', 1000, 1000);
        INSERT INTO payable_installments (id, payable_id, installment_number, due_date, amount_cents, paid_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000401', 1, '2026-12-31', 1000, 1001);`);
    },
  },
  {
    name: 'Proveedor extranjero con RUC → rechazado',
    expect: /ck_suppliers_country/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO suppliers (id, document_number, legal_name, country) VALUES (gen_random_uuid(), '20100000001', 'Foreign Inc', 'US');`,
      );
    },
  },
  {
    name: 'Cuenta bancaria verificada por quien la registró → rechazada',
    expect: /ck_supplier_bank_accounts/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000600', '20100000001', 'Proveedor SAC');
        INSERT INTO supplier_bank_accounts (id, supplier_id, bank_name, currency, account_number, holder_name,
            verification_status, verified_by_user_id, verified_at, created_by_user_id)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000600', 'BCP', 'PEN', '1931234567012', 'Proveedor SAC',
            'verified', '00000000-0000-7000-8000-000000000609', now(), '00000000-0000-7000-8000-000000000609');`);
    },
  },
  {
    name: 'OC en dólares sin tipo de cambio → rechazada',
    expect: /ck_purchase_orders_currency/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000600', '20100000001', 'Proveedor SAC');
        INSERT INTO purchase_orders (id, number, supplier_id, currency, created_by_user_id)
          VALUES (gen_random_uuid(), 'OC-000001', '00000000-0000-7000-8000-000000000600', 'USD', gen_random_uuid());`);
    },
  },
  {
    name: 'OC aprobada sin fecha de aprobación → rechazada',
    expect: /ck_purchase_orders_status/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000600', '20100000001', 'Proveedor SAC');
        INSERT INTO purchase_orders (id, number, supplier_id, status, created_by_user_id)
          VALUES (gen_random_uuid(), 'OC-000001', '00000000-0000-7000-8000-000000000600', 'approved', gen_random_uuid());`);
    },
  },
  {
    name: 'Recibir más de lo pedido en una línea de OC → rechazado',
    expect: /ck_purchase_order_lines_received/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000600', '20100000001', 'Proveedor SAC');
        INSERT INTO purchase_orders (id, number, supplier_id, status, currency, created_by_user_id)
          VALUES ('00000000-0000-7000-8000-000000000601', 'OC-000001', '00000000-0000-7000-8000-000000000600', 'draft', 'PEN', gen_random_uuid());
        INSERT INTO purchase_order_lines (id, purchase_order_id, line_number, description, quantity, quantity_received, unit_price, line_total_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000601', 1, 'Polo', 10, 11, 12.5, 12500);`);
    },
  },
  {
    name: 'Editar una recepción contabilizada → rechazado',
    expect: /ya está contabilizada/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000600', '20100000001', 'Proveedor SAC');
        INSERT INTO purchase_orders (id, number, supplier_id, status, currency, created_by_user_id)
          VALUES ('00000000-0000-7000-8000-000000000601', 'OC-000001', '00000000-0000-7000-8000-000000000600', 'draft', 'PEN', gen_random_uuid());
        INSERT INTO warehouses (id, code, name) VALUES ('00000000-0000-7000-8000-000000000602', 'ALMREC', 'Recepción');
        INSERT INTO goods_receipts (id, number, purchase_order_id, supplier_id, warehouse_id, status)
          VALUES ('00000000-0000-7000-8000-000000000603', 'REC-000001', '00000000-0000-7000-8000-000000000601',
            '00000000-0000-7000-8000-000000000600', '00000000-0000-7000-8000-000000000602', 'posted');
        UPDATE goods_receipts SET notes = 'cambio' WHERE id = '00000000-0000-7000-8000-000000000603';`);
    },
  },
  {
    name: 'Factura de proveedor con match aprobado sin aprobación → rechazado',
    expect: /ck_supplier_invoices_approval/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000700', '20100000001', 'Proveedor SAC');
        INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, total_cents, taxable_base_cents, igv_cents, match_status)
          VALUES ('00000000-0000-7000-8000-000000000701', '00000000-0000-7000-8000-000000000700', 'factura', '01', 'F001', '123', '2026-12-10', 11800, 10000, 1800, 'approved_exception');`);
    },
  },
  {
    name: 'Factura negociable sin plazo de disconformidad → rechazado',
    expect: /ck_supplier_invoices_conformity/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000700', '20100000001', 'Proveedor SAC');
        INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, total_cents, taxable_base_cents, igv_cents, payment_form, is_negotiable, conformity_status)
          VALUES ('00000000-0000-7000-8000-000000000701', '00000000-0000-7000-8000-000000000700', 'factura', '01', 'F001', '123', '2026-12-10', 11800, 10000, 1800, 'credito', true, 'pending');`);
    },
  },
  {
    name: 'Editar el total de una factura de proveedor → rechazado',
    expect: /no se modifica: se anula/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000700', '20100000001', 'Proveedor SAC');
        INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, total_cents, taxable_base_cents, igv_cents)
          VALUES ('00000000-0000-7000-8000-000000000701', '00000000-0000-7000-8000-000000000700', 'factura', '01', 'F001', '123', '2026-12-10', 11800, 10000, 1800);
        UPDATE supplier_invoices SET total_cents = 1 WHERE id = '00000000-0000-7000-8000-000000000701';`);
    },
  },
  {
    name: 'Cambiar una factura de proveedor anulada → rechazado',
    expect: /está anulada/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000700', '20100000001', 'Proveedor SAC');
        INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, total_cents, taxable_base_cents, igv_cents, status, status_reason, cancelled_at)
          VALUES ('00000000-0000-7000-8000-000000000701', '00000000-0000-7000-8000-000000000700', 'factura', '01', 'F001', '123', '2026-12-10', 11800, 10000, 1800, 'cancelled', 'Duplicada', now());
        UPDATE supplier_invoices SET notes = 'x' WHERE id = '00000000-0000-7000-8000-000000000701';`);
    },
  },
  {
    name: 'Cuenta por pagar retenida sin motivo → rechazado',
    expect: /ck_payables_net/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000700', '20100000001', 'Proveedor SAC');
        INSERT INTO payables (id, supplier_id, total_cents, net_to_pay_cents, status)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000700', 11800, 11800, 'on_hold');`);
    },
  },
  {
    name: 'Detracción depositada sin constancia → rechazado',
    expect: /ck_detractions_deposit/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000700', '20100000001', 'Proveedor SAC');
        INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, total_cents, taxable_base_cents, igv_cents)
          VALUES ('00000000-0000-7000-8000-000000000701', '00000000-0000-7000-8000-000000000700', 'factura', '01', 'F001', '123', '2026-12-10', 11800, 10000, 1800);
        INSERT INTO detractions (id, supplier_invoice_id, detraction_type_id, base_amount_cents, amount_cents, due_date, status, deposited_at)
          SELECT gen_random_uuid(), '00000000-0000-7000-8000-000000000701', id, 11800, 1416, '2027-01-08', 'deposited', '2026-12-20'
          FROM detraction_types WHERE sunat_code = '037';`);
    },
  },
  {
    name: 'Lote de pagos aprobado sin solicitud de aprobación → rechazado',
    expect: /ck_payment_batches_approval/,
    run: async (db) => {
      await db.exec(`INSERT INTO payment_batches (id, number, status, scheduled_date, total_cents, prepared_by_user_id, approved_at)
          VALUES (gen_random_uuid(), 'LP-000001', 'approved', '2026-12-15', 10000, gen_random_uuid(), now());`);
    },
  },
  {
    name: 'Cuenta de detracciones de la empresa en dólares → rechazado',
    expect: /ck_company_bank_accounts/,
    run: async (db) => {
      await db.exec(`INSERT INTO company_bank_accounts (id, bank_name, kind, currency, account_number)
          VALUES (gen_random_uuid(), 'Banco de la Nación', 'detraction', 'USD', '00-000-123456');`);
    },
  },
  {
    name: 'Pago por transferencia hecho sin número de operación → rechazado',
    expect: /ck_supplier_payments_sent/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000800', '20100000001', 'Proveedor SAC');
        INSERT INTO company_bank_accounts (id, bank_name, currency, account_number) VALUES ('00000000-0000-7000-8000-000000000801', 'BCP', 'PEN', '191-0000001-0-01');
        INSERT INTO payment_batches (id, number, status, scheduled_date, total_cents, prepared_by_user_id, company_bank_account_id, approval_request_id, approved_at)
          VALUES ('00000000-0000-7000-8000-000000000802', 'LP-000001', 'approved', '2026-12-15', 10000, gen_random_uuid(), '00000000-0000-7000-8000-000000000801', gen_random_uuid(), now());
        INSERT INTO supplier_payments (id, number, batch_id, supplier_id, company_bank_account_id, medium, payment_date, amount_cents, status, sent_at, created_by_user_id)
          VALUES (gen_random_uuid(), 'PG-000001', '00000000-0000-7000-8000-000000000802', '00000000-0000-7000-8000-000000000800',
            '00000000-0000-7000-8000-000000000801', 'transfer', '2026-12-15', 10000, 'sent', now(), gen_random_uuid());`);
    },
  },
  {
    name: 'Cambiar el monto de un pago hecho → rechazado',
    expect: /no cambian/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000800', '20100000001', 'Proveedor SAC');
        INSERT INTO company_bank_accounts (id, bank_name, currency, account_number) VALUES ('00000000-0000-7000-8000-000000000801', 'BCP', 'PEN', '191-0000001-0-01');
        INSERT INTO payment_batches (id, number, status, scheduled_date, total_cents, prepared_by_user_id, company_bank_account_id, approval_request_id, approved_at)
          VALUES ('00000000-0000-7000-8000-000000000802', 'LP-000001', 'approved', '2026-12-15', 10000, gen_random_uuid(), '00000000-0000-7000-8000-000000000801', gen_random_uuid(), now());
        INSERT INTO supplier_payments (id, number, batch_id, supplier_id, company_bank_account_id, medium, operation_number, payment_date, amount_cents, status, sent_at, created_by_user_id)
          VALUES ('00000000-0000-7000-8000-000000000803', 'PG-000001', '00000000-0000-7000-8000-000000000802', '00000000-0000-7000-8000-000000000800',
            '00000000-0000-7000-8000-000000000801', 'transfer', '123', '2026-12-15', 10000, 'sent', now(), gen_random_uuid());
        UPDATE supplier_payments SET amount_cents = 1 WHERE id = '00000000-0000-7000-8000-000000000803';`);
    },
  },
  {
    name: 'Reabrir un pago hecho → rechazado',
    expect: /ya se hizo en el banco/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppliers (id, document_number, legal_name) VALUES ('00000000-0000-7000-8000-000000000800', '20100000001', 'Proveedor SAC');
        INSERT INTO company_bank_accounts (id, bank_name, currency, account_number) VALUES ('00000000-0000-7000-8000-000000000801', 'BCP', 'PEN', '191-0000001-0-01');
        INSERT INTO payment_batches (id, number, status, scheduled_date, total_cents, prepared_by_user_id, company_bank_account_id, approval_request_id, approved_at)
          VALUES ('00000000-0000-7000-8000-000000000802', 'LP-000001', 'approved', '2026-12-15', 10000, gen_random_uuid(), '00000000-0000-7000-8000-000000000801', gen_random_uuid(), now());
        INSERT INTO supplier_payments (id, number, batch_id, supplier_id, company_bank_account_id, medium, operation_number, payment_date, amount_cents, status, sent_at, created_by_user_id)
          VALUES ('00000000-0000-7000-8000-000000000803', 'PG-000001', '00000000-0000-7000-8000-000000000802', '00000000-0000-7000-8000-000000000800',
            '00000000-0000-7000-8000-000000000801', 'transfer', '123', '2026-12-15', 10000, 'sent', now(), gen_random_uuid());
        UPDATE supplier_payments SET status = 'approved' WHERE id = '00000000-0000-7000-8000-000000000803';`);
    },
  },
  {
    name: 'treasury: extracto, conciliación con partidas que suman la línea, deshacer y borrar → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, matched_entity_id, amount_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000811', 'supplier_payment', gen_random_uuid(), -9500);
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, amount_cents, note)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000811', 'bank_fee', -500, null);
        UPDATE bank_statement_lines SET status = 'reconciled' WHERE id = '00000000-0000-7000-8000-000000000811';
        DELETE FROM bank_reconciliations WHERE statement_line_id = '00000000-0000-7000-8000-000000000811';
        UPDATE bank_statement_lines SET status = 'unreconciled' WHERE id = '00000000-0000-7000-8000-000000000811';
        DELETE FROM bank_statements WHERE id = '00000000-0000-7000-8000-000000000810';`);
    },
  },
  {
    name: 'treasury: extracto que se superpone con otro de la cuenta → rechazado',
    expect: /se superpone/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_statements (id, company_bank_account_id, period_from, period_to, opening_balance_cents, closing_balance_cents, imported_by_user_id)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000801', '2026-12-10', '2026-12-31', 0, 0, gen_random_uuid());`);
    },
  },
  {
    name: 'treasury: cambiar el monto de una línea del extracto → rechazado',
    expect: /no cambia/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        UPDATE bank_statement_lines SET amount_cents = -1 WHERE id = '00000000-0000-7000-8000-000000000811';`);
    },
  },
  {
    name: 'treasury: línea conciliada con partidas que no suman su monto → rechazado',
    expect: /no suman la línea/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, amount_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000811', 'bank_fee', -500);
        UPDATE bank_statement_lines SET status = 'reconciled' WHERE id = '00000000-0000-7000-8000-000000000811';`);
    },
  },
  {
    name: 'treasury: un pago a proveedor como abono → rechazado',
    expect: /ck_bank_reconciliations_sign|signo de la línea/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, matched_entity_id, amount_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000812', 'supplier_payment', gen_random_uuid(), 50000);`);
    },
  },
  {
    name: 'treasury: el mismo documento en dos líneas → rechazado',
    expect: /bank_reconciliations_entity_key|duplicate key/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, matched_entity_id, amount_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000812', 'psp_settlement', '00000000-0000-7000-8000-000000000899', 20000),
                 (gen_random_uuid(), '00000000-0000-7000-8000-000000000812', 'psp_settlement', '00000000-0000-7000-8000-000000000899', 30000);`);
    },
  },
  {
    name: 'treasury: otro concepto sin nota → rechazado',
    expect: /ck_bank_reconciliations_note/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, amount_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000812', 'other', 50000);`);
    },
  },
  {
    name: 'treasury: borrar un extracto con líneas conciliadas → rechazado',
    expect: /tiene líneas conciliadas/,
    run: async (db) => {
      await db.exec(`${STATEMENT}
        INSERT INTO bank_reconciliations (id, statement_line_id, match_type, amount_cents)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000811', 'bank_fee', -10000);
        UPDATE bank_statement_lines SET status = 'reconciled' WHERE id = '00000000-0000-7000-8000-000000000811';
        DELETE FROM bank_statements WHERE id = '00000000-0000-7000-8000-000000000810';`);
    },
  },
  {
    name: 'accounting: asiento manual de apertura fuera del diario APE → rechazado',
    expect: /ck_manual_journal_entries_opening/,
    run: async (db) => {
      await db.exec(USERS + manualEntry(`'opening'`, `'GEN'`, `'2026-01-01'`));
    },
  },
  {
    name: 'accounting: asiento manual contabilizado sin asiento del diario → rechazado',
    expect: /ck_manual_journal_entries_posted/,
    run: async (db) => {
      await db.exec(
        USERS +
          manualEntry() +
          `UPDATE manual_journal_entries SET status = 'approved', approval_request_id = gen_random_uuid() WHERE id = '${MANUAL}';
           UPDATE manual_journal_entries SET status = 'posted', posted_at = now() WHERE id = '${MANUAL}';`,
      );
    },
  },
  {
    name: 'accounting: contabilizar un asiento manual sin aprobar → rechazado',
    expect: /Solo se contabiliza un asiento manual aprobado/,
    run: async (db) => {
      await db.exec(
        BALANCED_POSTED +
          USERS +
          manualEntry() +
          `UPDATE manual_journal_entries SET status = 'posted', posted_at = now(), journal_entry_id = '${E1}',
             approval_request_id = gen_random_uuid() WHERE id = '${MANUAL}';`,
      );
    },
  },
  {
    name: 'accounting: editar las líneas de un asiento manual por aprobar → rechazado',
    expect: /Solo un borrador se edita/,
    run: async (db) => {
      await db.exec(
        USERS +
          manualEntry() +
          `UPDATE manual_journal_entries SET status = 'pending_approval', approval_request_id = gen_random_uuid() WHERE id = '${MANUAL}';
           UPDATE manual_journal_entries SET total_cents = 99 WHERE id = '${MANUAL}';`,
      );
    },
  },
  {
    name: 'accounting: cambiar o borrar un asiento manual anulado → rechazado',
    expect: /ya está cancelled/,
    run: async (db) => {
      await db.exec(
        USERS +
          manualEntry() +
          `UPDATE manual_journal_entries SET status = 'cancelled', cancelled_at = now(), status_reason = 'Duplicado' WHERE id = '${MANUAL}';
           UPDATE manual_journal_entries SET status = 'draft', cancelled_at = NULL WHERE id = '${MANUAL}';`,
      );
    },
  },
  {
    name: 'sales: línea de cotización con total distinto de precio × cantidad → rechazada',
    expect: /ck_quote_lines_values/,
    run: async (db) => {
      await db.exec(
        VARIANT + QUOTE.replace('1, 11800, 10, 10620, 10620, 1620', '2, 11800, 10, 10620, 10620, 1620'),
      );
    },
  },
  {
    name: 'sales: cambiar las líneas o montos de una cotización enviada → rechazado',
    expect: /solo cambian en borrador/,
    run: async (db) => {
      await db.exec(
        VARIANT +
          QUOTE +
          `UPDATE quotes SET status = 'sent' WHERE id = '00000000-0000-7000-8000-000000000a02';
           DELETE FROM quote_lines WHERE quote_id = '00000000-0000-7000-8000-000000000a02';`,
      );
    },
  },
  {
    name: 'sales: cotización aceptada sin pedido de venta → rechazada',
    expect: /ck_quotes_status/,
    run: async (db) => {
      await db.exec(
        VARIANT +
          QUOTE +
          `UPDATE quotes SET status = 'accepted' WHERE id = '00000000-0000-7000-8000-000000000a02';`,
      );
    },
  },
  {
    name: 'sales: línea de crédito activa sin aprobación → rechazada',
    expect: /ck_customer_credit_profiles_active/,
    run: async (db) => {
      await db.exec(
        QUOTE.split(';')[0] +
          `; INSERT INTO customer_credit_profiles (customer_id, credit_limit_cents, terms_days, status)
             VALUES ('00000000-0000-7000-8000-000000000a01', 500000, 30, 'active');`,
      );
    },
  },
  {
    name: 'sales: pedido B2B sin cliente o con boleta → rechazado',
    expect: /ck_sales_orders_b2b/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO sales_orders (id, number, channel, external_reference, status, invoice_kind)
           VALUES (gen_random_uuid(), 'VD-000001', 'b2b', gen_random_uuid()::text, 'approved', 'boleta');`,
      );
    },
  },
  {
    name: 'billing: factura al crédito cuyas cuotas no suman el monto neto pendiente → rechazada',
    expect: /no suman el monto neto pendiente/,
    run: async (db) => {
      await db.exec(
        B2B_INVOICE.replace("'2026-12-31', 118000);\n  UPDATE", "'2026-12-31', 100000);\n  UPDATE"),
      );
    },
  },
  {
    name: 'billing: boleta al crédito → rechazada',
    expect: /ck_invoices_payment_form/,
    run: async (db) => {
      await db.exec(`INSERT INTO invoices (id, doc_type, sunat_doc_code, series, number, issue_date, customer_doc_type,
          customer_doc_number, customer_name, taxable_base_cents, igv_cents, total_cents, payment_form, net_pending_cents)
        VALUES (gen_random_uuid(), 'boleta', '03', 'B001', 9, '2026-12-01', 'dni', '12345678', 'Ana', 10000, 1800, 11800,
          'credito', 11800);`);
    },
  },
  {
    name: 'receivables: cobro identificado sin cliente o en efectivo con número inválido → rechazado',
    expect: /ck_customer_receipts_status/,
    run: async (db) => {
      await db.exec(`INSERT INTO customer_receipts (id, number, medium, operation_number, receipt_date, amount_cents, status)
        VALUES (gen_random_uuid(), 'COB-000009', 'transfer', 'OP-9', '2027-01-05', 1000, 'identified');`);
    },
  },
  {
    name: 'receivables: cambiar el monto de un cobro o borrar su aplicación → rechazado',
    expect: /no cambia|no se modifica/,
    run: async (db) => {
      await db.exec(
        B2B_INVOICE +
          RECEIPT +
          `INSERT INTO receipt_applications (id, receipt_id, receivable_installment_id, amount_cents)
             VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b05', '00000000-0000-7000-8000-000000000b04', 50000);
           DELETE FROM receipt_applications WHERE receipt_id = '00000000-0000-7000-8000-000000000b05';`,
      );
    },
  },
  {
    name: 'receivables: aplicar un cobro a la cuota de otro cliente → rechazado',
    expect: /clientes distintos/,
    run: async (db) => {
      await db.exec(
        B2B_INVOICE +
          QUOTE.split(';')[0] +
          `; INSERT INTO customer_receipts (id, number, customer_id, medium, operation_number, receipt_date, amount_cents, status)
             VALUES ('00000000-0000-7000-8000-000000000b06', 'COB-000002', '00000000-0000-7000-8000-000000000a01',
                     'transfer', 'OP-2', '2027-01-05', 1000, 'identified');
           INSERT INTO receipt_applications (id, receipt_id, receivable_installment_id, amount_cents)
             VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b06', '00000000-0000-7000-8000-000000000b04', 1000);`,
      );
    },
  },
  {
    name: 'receivables: editar una gestión de cobranza → rechazado',
    expect: /gestión de cobranza no se modifica/,
    run: async (db) => {
      await db.exec(
        USERS +
          B2B_INVOICE +
          `INSERT INTO collection_actions (id, receivable_id, customer_id, action, channel, result, performed_by_user_id)
             VALUES ('00000000-0000-7000-8000-000000000b07', '00000000-0000-7000-8000-000000000b03',
                     '00000000-0000-7000-8000-000000000b01', 'call', 'phone', 'Pagará el viernes',
                     (SELECT id FROM users ORDER BY id LIMIT 1));
           UPDATE collection_actions SET result = 'otra cosa' WHERE id = '00000000-0000-7000-8000-000000000b07';`,
      );
    },
  },
  {
    name: 'accounting: borrar un asiento manual → rechazado',
    expect: /no se borra/,
    run: async (db) => {
      await db.exec(USERS + manualEntry() + `DELETE FROM manual_journal_entries WHERE id = '${MANUAL}';`);
    },
  },
  {
    name: 'accounting: revaluación cuya diferencia no cuadra → rechazada',
    expect: /ck_fx_revaluations_difference/,
    run: async (db) => {
      await db.exec(`INSERT INTO fx_revaluations (id, period_id, account_code, currency, foreign_balance_cents, rate,
          previous_pen_cents, new_pen_cents, difference_cents)
        VALUES (gen_random_uuid(), ${DEC_2026}, '1041', 'USD', 1000, 3.7, 3600, 3700, 50);`);
    },
  },
  {
    name: 'accounting: aceptar un control bloqueante del cierre → rechazado',
    expect: /ck_closing_checklist_items_blocking/,
    run: async (db) => {
      await db.exec(`INSERT INTO closing_checklist_items (id, period_id, item, status, blocking)
        VALUES (gen_random_uuid(), ${DEC_2026}, 'fx_revaluation', 'acknowledged', true);`);
    },
  },
  {
    name: 'semilla: tres estados financieros con todas las cuentas del PCGE mapeadas en la situación financiera → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF (SELECT count(DISTINCT statement) FROM financial_statement_lines) <> 3
          OR EXISTS (
            SELECT 1 FROM accounts a
             WHERE a.level = 1 AND a.element BETWEEN 1 AND 9
               AND NOT EXISTS (
                 SELECT 1 FROM account_statement_mappings m
                   JOIN financial_statement_lines l ON l.id = m.line_id AND l.statement = 'balance_sheet'
                  WHERE m.account_code = a.code))
        THEN RAISE EXCEPTION 'Estados financieros incompletos'; END IF;
      END $$;`);
    },
  },
  {
    name: 'accounting: una cuenta en dos rubros del mismo estado → rechazada',
    expect: /ya está en otro rubro/,
    run: async (db) => {
      await db.exec(`INSERT INTO account_statement_mappings (id, line_id, account_code, sign)
        SELECT gen_random_uuid(), id, '10', 1 FROM financial_statement_lines
         WHERE statement = 'balance_sheet' AND code = 'ACT_CXC';`);
    },
  },
  {
    name: 'accounting: cuentas en un rubro con hijos → rechazadas',
    expect: /no lleva cuentas/,
    run: async (db) => {
      await db.exec(`INSERT INTO account_statement_mappings (id, line_id, account_code, sign)
        SELECT gen_random_uuid(), id, '33', 1 FROM financial_statement_lines
         WHERE statement = 'income_nature' AND code = 'RES';`);
    },
  },
  {
    name: 'accounting: rubro hijo de otro estado → rechazado',
    expect: /mismo estado/,
    run: async (db) => {
      await db.exec(`INSERT INTO financial_statement_lines (id, statement, code, name, parent_id)
        SELECT gen_random_uuid(), 'income_nature', 'OTRO', 'Otro', id FROM financial_statement_lines
         WHERE statement = 'balance_sheet' AND code = 'ACT';`);
    },
  },
  {
    name: 'accounting: rubro con código o estado inválido → rechazado',
    expect: /ck_financial_statement_lines/,
    run: async (db) => {
      await db.exec(`INSERT INTO financial_statement_lines (id, statement, code, name)
        VALUES (gen_random_uuid(), 'cash_flow', 'bad', 'Malo');`);
    },
  },
  {
    name: 'marketplaces: cuenta con código reservado (WEB) → rechazada',
    expect: /ck_marketplace_accounts/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO marketplace_accounts (id, code, name, provider) VALUES (gen_random_uuid(), 'WEB', 'Tienda', 'fake');`,
      );
    },
  },
  {
    name: 'marketplaces: cambiar el código de una cuenta → rechazado',
    expect: /El código y el proveedor de la cuenta no cambian/,
    run: async (db) => {
      await db.exec(MARKETPLACE);
      await db.exec(
        `UPDATE marketplace_accounts SET code = 'FAL2' WHERE id = '00000000-0000-7000-8000-000000000901';`,
      );
    },
  },
  {
    name: 'marketplaces: publicación con stock publicado sin fecha → rechazada',
    expect: /ck_marketplace_listings/,
    run: async (db) => {
      await db.exec(VARIANT + MARKETPLACE);
      await db.exec(`INSERT INTO marketplace_listings (id, account_id, variant_id, external_sku, published_stock)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000901', '00000000-0000-7000-8000-000000000011', 'POLO-ROJ-M', 3);`);
    },
  },
  {
    name: 'marketplaces: pedido importado sin pedido de venta → rechazado',
    expect: /ck_marketplace_orders/,
    run: async (db) => {
      await db.exec(MARKETPLACE);
      await db.exec(
        `UPDATE marketplace_orders SET status = 'imported' WHERE id = '00000000-0000-7000-8000-000000000902';`,
      );
    },
  },
  {
    name: 'marketplaces: borrar un pedido → rechazado',
    expect: /Un pedido de marketplace no se borra/,
    run: async (db) => {
      await db.exec(MARKETPLACE);
      await db.exec(`DELETE FROM marketplace_orders WHERE id = '00000000-0000-7000-8000-000000000902';`);
    },
  },
  {
    name: 'marketplaces: reabrir un pedido cancelado → rechazado',
    expect: /Un pedido cancelado no se reabre/,
    run: async (db) => {
      await db.exec(MARKETPLACE);
      await db.exec(`UPDATE marketplace_orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'Cliente'
        WHERE id = '00000000-0000-7000-8000-000000000902';`);
      await db.exec(`UPDATE marketplace_orders SET status = 'received', cancelled_at = NULL
        WHERE id = '00000000-0000-7000-8000-000000000902';`);
    },
  },
  {
    name: 'sales: pedido de marketplace con número o referencia inválidos → rechazado',
    expect: /ck_sales_orders_marketplace/,
    run: async (db) => {
      await db.exec(`INSERT INTO sales_orders (id, number, channel, external_reference, status, invoice_kind)
        VALUES (gen_random_uuid(), 'WEB-1', 'marketplace', 'FAL:1', 'approved', 'boleta');`);
    },
  },
  {
    name: 'semilla: series y determinaciones de marketplaces → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF (SELECT count(*) FROM invoice_series WHERE channel = 'marketplace') <> 4
          OR NOT EXISTS (SELECT 1 FROM accounts WHERE code = '16823' AND is_postable)
          OR NOT EXISTS (SELECT 1 FROM posting_rule_lines WHERE determination_key = 'psp_receivable')
        THEN RAISE EXCEPTION 'Semilla de marketplaces incompleta'; END IF;
      END $$;`);
    },
  },
  {
    name: 'pos: cambiar el código de una caja → rechazado',
    expect: /El código de la caja no cambia/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(
        `UPDATE pos_registers SET code = 'MIR02' WHERE id = '00000000-0000-7000-8000-000000000a01';`,
      );
    },
  },
  {
    name: 'pos: segundo turno abierto en la misma caja → rechazado',
    expect: /pos_sessions_open_register_key/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(`INSERT INTO pos_sessions (id, number, register_id, cashier_user_id, cashier_name, previous_cash_cents, opening_float_cents, opened_at)
        VALUES (gen_random_uuid(), 'TUR-000002', '00000000-0000-7000-8000-000000000a01', gen_random_uuid(), 'Luis', 0, 0, now());`);
    },
  },
  {
    name: 'pos: turno cerrado sin arqueo completo → rechazado',
    expect: /ck_pos_sessions/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(
        `UPDATE pos_sessions SET status = 'closed', closed_at = now() WHERE id = '00000000-0000-7000-8000-000000000a02';`,
      );
    },
  },
  {
    name: 'pos: diferencia del arqueo que no es contado − esperado → rechazada',
    expect: /ck_pos_sessions/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(`UPDATE pos_sessions SET status = 'closed', closed_at = now(), closed_by_user_id = gen_random_uuid(),
          closed_by_name = 'Ana', expected_cash_cents = 1000, counted_cash_cents = 900, difference_cents = 0, deposit_cents = 0
        WHERE id = '00000000-0000-7000-8000-000000000a02';`);
    },
  },
  {
    name: 'pos: reabrir un turno cerrado → rechazado',
    expect: /Un turno cerrado no cambia/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(`UPDATE pos_sessions SET status = 'closed', closed_at = now(), closed_by_user_id = gen_random_uuid(),
          closed_by_name = 'Ana', expected_cash_cents = 1000, counted_cash_cents = 900, difference_cents = -100, deposit_cents = 0
        WHERE id = '00000000-0000-7000-8000-000000000a02';`);
      await db.exec(
        `UPDATE pos_sessions SET status = 'open' WHERE id = '00000000-0000-7000-8000-000000000a02';`,
      );
    },
  },
  {
    name: 'pos: movimiento de efectivo en un turno cerrado → rechazado',
    expect: /El turno de caja no está abierto/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(`UPDATE pos_sessions SET status = 'closed', closed_at = now(), closed_by_user_id = gen_random_uuid(),
          closed_by_name = 'Ana', expected_cash_cents = 1000, counted_cash_cents = 1000, difference_cents = 0, deposit_cents = 0
        WHERE id = '00000000-0000-7000-8000-000000000a02';`);
      await db.exec(`INSERT INTO pos_cash_movements (id, session_id, kind, amount_cents, reason, created_by_user_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000a02', 'pay_out', 100, 'Retiro', gen_random_uuid());`);
    },
  },
  {
    name: 'pos: borrar un movimiento de efectivo → rechazado',
    expect: /Este registro de caja no se modifica ni se borra/,
    run: async (db) => {
      await db.exec(POS);
      await db.exec(`DELETE FROM pos_cash_movements WHERE id = '00000000-0000-7000-8000-000000000a03';`);
    },
  },
  {
    name: 'sales: pedido de caja con número o plazo inválidos → rechazado',
    expect: /ck_sales_orders_pos/,
    run: async (db) => {
      await db.exec(`INSERT INTO sales_orders (id, number, channel, external_reference, status, invoice_kind)
        VALUES (gen_random_uuid(), 'WEB-9', 'pos', 'WEB-9', 'shipped', 'boleta');`);
    },
  },
  {
    name: 'semilla: rol cajero, series, políticas y regla contable del turno → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM roles WHERE code = 'cashier')
          OR (SELECT count(*) FROM invoice_series WHERE channel = 'pos') <> 4
          OR (SELECT count(*) FROM business_policies WHERE key LIKE 'pos_%') <> 2
          OR NOT EXISTS (SELECT 1 FROM accounts WHERE code = '16824' AND is_bridge)
          OR (SELECT count(*) FROM posting_rule_lines l JOIN posting_rules r ON r.id = l.rule_id
               WHERE r.event_type = 'pos_session.closed') <> 13
        THEN RAISE EXCEPTION 'Semilla del POS incompleta'; END IF;
      END $$;`);
    },
  },
  {
    name: 'customs: expediente con número o transporte inválidos → rechazado',
    expect: /ck_import_files_(number|transport)/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`INSERT INTO import_files (id, number, supplier_id, warehouse_id, transport_mode, created_by_user_id)
        VALUES (gen_random_uuid(), 'IMP-1', '00000000-0000-7000-8000-000000000b00', ${WAREHOUSE}, 'rail', gen_random_uuid());`);
    },
  },
  {
    name: 'customs: expediente anulado sin motivo → rechazado',
    expect: /ck_import_files_cancelled/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(
        `UPDATE import_files SET status = 'cancelled', cancelled_at = now() WHERE id = '00000000-0000-7000-8000-000000000b01';`,
      );
    },
  },
  {
    name: 'customs: DAM cuyo total no es la suma de sus tributos → rechazada',
    expect: /ck_customs_declarations_amounts/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`INSERT INTO customs_declarations (id, import_file_id, number, declared_on, exchange_rate, fob_usd_cents, igv_cents, total_cents, created_by_user_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b01', '118-2026-10-000002', '2026-12-20', 3.75, 100, 100, 99, gen_random_uuid());`);
    },
  },
  {
    name: 'customs: DAM pagada sin número de operación → rechazada',
    expect: /ck_customs_declarations_paid/,
    run: async (db) => {
      await db.exec(IMPORT + STATEMENT);
      await db.exec(`UPDATE customs_declarations SET status = 'paid', paid_on = '2026-12-21',
          company_bank_account_id = '00000000-0000-7000-8000-000000000801', paid_by_user_id = gen_random_uuid()
        WHERE id = '00000000-0000-7000-8000-000000000b02';`);
    },
  },
  {
    name: 'customs: cambiar o borrar una DAM pagada → rechazado',
    expect: /Una DAM pagada no (cambia|se borra)/,
    run: async (db) => {
      await db.exec(IMPORT + STATEMENT);
      await db.exec(`UPDATE customs_declarations SET status = 'paid', paid_on = '2026-12-21', operation_number = 'OP1',
          company_bank_account_id = '00000000-0000-7000-8000-000000000801', paid_by_user_id = gen_random_uuid()
        WHERE id = '00000000-0000-7000-8000-000000000b02';`);
      await db.exec(`DELETE FROM import_costs WHERE id = '00000000-0000-7000-8000-000000000b03';
        DELETE FROM customs_declarations WHERE id = '00000000-0000-7000-8000-000000000b02';`);
    },
  },
  {
    name: 'customs: editar los tributos de una DAM registrada → rechazado',
    expect: /Los datos de la DAM no cambian/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`UPDATE customs_declarations SET igv_cents = 7400, total_cents = 9900
        WHERE id = '00000000-0000-7000-8000-000000000b02';`);
    },
  },
  {
    name: 'customs: gasto con factura y DAM a la vez, o dos gastos de la misma DAM → rechazado',
    expect: /ck_import_costs_source|import_costs_declaration_key/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`INSERT INTO import_costs (id, import_file_id, concept, description, customs_declaration_id, currency, amount_cents, amount_pen_cents, basis, created_by_user_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b01', 'customs_duties', 'Otra vez', '00000000-0000-7000-8000-000000000b02', 'PEN', 1, 1, 'value', gen_random_uuid());`);
    },
  },
  {
    name: 'customs: gasto en dólares sin tipo de cambio → rechazado',
    expect: /ck_import_costs_amount/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`
        INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, currency, total_cents, non_taxable_cents, igv_cents, match_status)
          VALUES ('00000000-0000-7000-8000-000000000b04', '00000000-0000-7000-8000-000000000b00', 'non_domiciled', '91', 'EXT', 'FRT-1', '2026-12-10', 'USD', 2000, 2000, 0, 'not_required');
        INSERT INTO import_costs (id, import_file_id, concept, description, supplier_invoice_id, currency, amount_cents, amount_pen_cents, basis, created_by_user_id)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b01', 'freight', 'Flete', '00000000-0000-7000-8000-000000000b04', 'USD', 2000, 7500, 'value', gen_random_uuid());`);
    },
  },
  {
    name: 'payables: factura del exterior con IGV o serie distinta de EXT → rechazada',
    expect: /ck_supplier_invoices_document/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`INSERT INTO supplier_invoices (id, supplier_id, doc_type, sunat_doc_code, series, number, issue_date, currency, total_cents, taxable_base_cents, igv_cents, match_status)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000b00', 'non_domiciled', '91', 'EXT', 'INV-1', '2026-12-10', 'USD', 1180, 1000, 180, 'not_required');`);
    },
  },
  {
    name: 'customs: liquidación cuyo total no es inventario + costo de ventas → rechazada',
    expect: /ck_import_liquidations_amounts/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status)
          VALUES ('00000000-0000-7000-8000-000000000b05', 'INV-990001', 'cost_revaluation', 'pending_approval');
        INSERT INTO import_liquidations (id, number, import_file_id, sequence, inventory_document_id, total_cents, inventory_cents, cost_of_sales_cents, created_by_user_id)
          VALUES (gen_random_uuid(), 'LIQ-000001', '00000000-0000-7000-8000-000000000b01', 1, '00000000-0000-7000-8000-000000000b05', 2500, 2000, 400, gen_random_uuid());`);
    },
  },
  {
    name: 'customs: gasto liquidado que se quita → rechazado',
    expect: /Un gasto liquidado no se borra/,
    run: async (db) => {
      await db.exec(IMPORT);
      await db.exec(`INSERT INTO inventory_documents (id, number, type, status)
          VALUES ('00000000-0000-7000-8000-000000000b05', 'INV-990001', 'cost_revaluation', 'pending_approval');
        INSERT INTO import_liquidations (id, number, import_file_id, sequence, inventory_document_id, total_cents, inventory_cents, cost_of_sales_cents, created_by_user_id)
          VALUES ('00000000-0000-7000-8000-000000000b06', 'LIQ-000001', '00000000-0000-7000-8000-000000000b01', 1, '00000000-0000-7000-8000-000000000b05', 2500, 2000, 500, gen_random_uuid());
        UPDATE import_costs SET liquidation_id = '00000000-0000-7000-8000-000000000b06' WHERE id = '00000000-0000-7000-8000-000000000b03';
        DELETE FROM import_costs WHERE id = '00000000-0000-7000-8000-000000000b03';`);
    },
  },
  {
    name: 'treasury: DAM conciliada con un abono → rechazada',
    expect: /ck_bank_reconciliations_sign/,
    run: async (db) => {
      await db.exec(STATEMENT);
      await db.exec(`INSERT INTO bank_reconciliations (id, statement_line_id, match_type, matched_entity_id, amount_cents, reconciled_by_user_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000812', 'customs_declaration', gen_random_uuid(), 50000, gen_random_uuid());`);
    },
  },
  {
    name: 'semilla: permisos, cuentas, categorías y reglas de importaciones → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF (SELECT count(*) FROM permissions WHERE code LIKE 'erp:customs.%') <> 3
          OR (SELECT count(*) FROM expense_categories WHERE code LIKE 'import_%') <> 4
          OR NOT EXISTS (SELECT 1 FROM accounts WHERE code = '40113' AND is_postable)
          OR NOT EXISTS (SELECT 1 FROM posting_rules WHERE event_type = 'customs_declaration.paid')
          OR NOT EXISTS (SELECT 1 FROM posting_rules WHERE code = 'inventory-cost-revaluation')
        THEN RAISE EXCEPTION 'Semilla de importaciones incompleta'; END IF;
      END $$;`);
    },
  },
  {
    name: 'semilla: Ubigeo INEI completo (1892 distritos, 196 provincias, 25 departamentos) → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF (SELECT count(*) FROM ubigeos) <> 1892
          OR (SELECT count(DISTINCT province_code) FROM ubigeos) <> 196
          OR (SELECT count(DISTINCT department_code) FROM ubigeos) <> 25
          OR EXISTS (SELECT 1 FROM ubigeos WHERE left(code, 2) <> department_code OR left(code, 4) <> province_code)
          OR NOT EXISTS (SELECT 1 FROM ubigeos WHERE code = '150122' AND district = 'MIRAFLORES')
        THEN RAISE EXCEPTION 'Ubigeo incompleto'; END IF;
      END $$;`);
    },
  },
];

async function main(): Promise<void> {
  const db = await setup();
  const tables = await one<{ n: number }>(
    db,
    "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'",
  );
  console.log(`erp_db: ${tables.n} tablas creadas\n`);

  let failed = 0;
  for (const c of cases) {
    await db.exec('BEGIN');
    let outcome: string;
    try {
      await c.run(db);
      outcome = c.expect === 'ok' ? 'ok' : 'FALLÓ: debía rechazarse y se aceptó';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome = c.expect instanceof RegExp && c.expect.test(message) ? 'ok' : `FALLÓ: ${message}`;
    } finally {
      await db.exec('ROLLBACK');
    }
    if (outcome !== 'ok') failed++;
    console.log(`${outcome === 'ok' ? '✔' : '✘'} ${c.name}${outcome === 'ok' ? '' : `\n    ${outcome}`}`);
  }
  console.log(`\n${cases.length - failed}/${cases.length} casos correctos`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
