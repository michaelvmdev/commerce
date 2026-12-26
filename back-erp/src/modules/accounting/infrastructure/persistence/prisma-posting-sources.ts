import { Injectable } from '@nestjs/common';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { isoDate } from '../../../payables/infrastructure/persistence/prisma-payables';
import { type Party, type PostingFacts, allocate, toFunctional } from '../../domain/posting';
import {
  type PostingSources,
  type ReversalCandidate,
  type SourceCursor,
  type SourceKind,
  type WaitingDocuments,
} from '../../application/ports';

/** Tipo de documento de identidad SUNAT (catálogo 06). */
const SUNAT_DOC_TYPE: Record<string, string> = {
  dni: '1',
  ce: '4',
  ruc: '6',
  passport: '7',
  foreign_tax_id: '0',
};

const partyOf = (docType: string, docNumber: string, name: string): Party => ({
  docType: SUNAT_DOC_TYPE[docType] ?? '0',
  docNumber,
  name: name.slice(0, 200),
});

/** RUC de la SUNAT (aduanas), tercero del pago de la DAM. */
const SUNAT_RUC = '20131312955';

const num = (value: bigint | number | null): number => (value === null ? 0 : Number(value));

/** La cuenta contable de la cuenta bancaria (`10xx`); sin ella, la determinación `bank`. */
const bankAccount = (code: string | null): Record<string, string> => (code === null ? {} : { bank: code });

/** Tipo de cambio venta SUNAT más reciente hasta la fecha del documento (para lo que no lo trae). */
const SUNAT_RATE = (dateColumn: Prisma.Sql) => Prisma.sql`(
  SELECT er.sell::text FROM exchange_rates er
   WHERE er.currency = 'USD' AND er.source = 'sunat' AND er.date <= ${dateColumn}
   ORDER BY er.date DESC LIMIT 1)`;

/** Sin un asiento automático vigente del documento (los extornados no cuentan). */
const notPosted = (kind: SourceKind) => Prisma.sql`NOT EXISTS (
  SELECT 1 FROM journal_entries je
   WHERE je.source_type = ${kind} AND je.source_id = x.id AND je.is_automatic
     AND je.reversal_of_id IS NULL AND je.status IN ('draft', 'pending_approval', 'posted'))`;

const after = (cursor: SourceCursor | null) =>
  cursor === null ? Prisma.sql`TRUE` : Prisma.sql`(x.d, x.id) > (${cursor.date}::date, ${cursor.id}::uuid)`;

/** Selecciona de una consulta `src` (con columnas `id` y `d`) lo pendiente, en orden. */
const page = (src: Prisma.Sql, kind: SourceKind, cursor: SourceCursor | null, limit: number) => Prisma.sql`
  SELECT * FROM (${src}) x WHERE ${notPosted(kind)} AND ${after(cursor)} ORDER BY x.d, x.id LIMIT ${limit}`;

const DOC_LABEL: Record<string, string> = {
  factura: 'Factura',
  boleta: 'Boleta',
  nota_credito: 'Nota de crédito',
  sale_shipment: 'Salida por venta',
  customer_return: 'Devolución de cliente',
  purchase_receipt: 'Recepción de compra',
  initial_balance: 'Saldo inicial',
  count_adjustment: 'Ajuste por conteo',
  shrinkage: 'Merma',
  damage: 'Desmedro',
  theft: 'Robo',
  internal_consumption: 'Consumo interno',
  supplier_return: 'Devolución a proveedor',
  cost_revaluation: 'Liquidación de importación',
};

/**
 * Los documentos de los demás módulos vistos como hechos contables (doc 16 §5), con consultas SQL de
 * solo lectura sobre sus tablas. Cada tipo define qué documento está listo para contabilizarse y su
 * fecha contable; los montos van en soles (los de otra moneda, con su tipo de cambio).
 */
@Injectable()
export class PrismaPostingSources implements PostingSources {
  constructor(private readonly prisma: PrismaService) {}

  toPost(kind: SourceKind, cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    switch (kind) {
      case 'invoice':
        return this.invoices(cursor, limit);
      case 'inventory_document':
        return this.inventoryDocuments(cursor, limit);
      case 'supplier_invoice':
        return this.supplierInvoices(cursor, limit);
      case 'supplier_payment':
        return this.supplierPayments(cursor, limit);
      case 'detraction':
        return this.detractions(cursor, limit);
      case 'customs_declaration':
        return this.customsDeclarations(cursor, limit);
      case 'psp_settlement':
        return this.settlements(cursor, limit);
      case 'bank_statement_line':
        return this.bankLines(cursor, limit);
      case 'pos_session':
        return this.posSessions(cursor, limit);
    }
  }

  // ─── Ventas: boleta, factura y nota de crédito aceptadas (o anuladas después) ───

  private async invoices(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        doc_type: string;
        sunat_doc_code: string;
        series: string;
        number: number;
        customer_doc_type: string;
        customer_doc_number: string;
        customer_name: string;
        currency: string;
        rate: string | null;
        igv_cents: bigint;
        total_cents: bigint;
        note_reason_code: string | null;
        channel: string | null;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT i.id, i.issue_date AS d, i.doc_type::text AS doc_type, i.sunat_doc_code, i.series, i.number,
                 i.customer_doc_type::text AS customer_doc_type, i.customer_doc_number, i.customer_name,
                 i.currency, COALESCE(i.exchange_rate::text, ${SUNAT_RATE(Prisma.sql`i.issue_date`)}) AS rate,
                 i.igv_cents, i.total_cents, i.note_reason_code,
                 COALESCE(so.channel::text, rso.channel::text) AS channel
            FROM invoices i
            LEFT JOIN sales_orders so ON so.id = i.sales_order_id
            LEFT JOIN invoices r ON r.id = i.reference_invoice_id
            LEFT JOIN sales_orders rso ON rso.id = r.sales_order_id
           WHERE i.status IN ('accepted', 'observed', 'voided')
             AND i.doc_type IN ('factura', 'boleta', 'nota_credito')
             AND (i.currency = 'PEN' OR i.exchange_rate IS NOT NULL
                  OR ${SUNAT_RATE(Prisma.sql`i.issue_date`)} IS NOT NULL)`,
        'invoice',
        cursor,
        limit,
      ),
    );
    if (rows.length === 0) return [];
    const lines = await this.prisma.$queryRaw<
      {
        invoice_id: string;
        taxable_base_cents: bigint;
        igv_cents: bigint;
        total_cents: bigint;
        igv_affectation_code: string;
        is_free: boolean;
        sku: string | null;
        category: string | null;
      }[]
    >`
      SELECT l.invoice_id, l.taxable_base_cents, l.igv_cents, l.total_cents, l.igv_affectation_code,
             l.is_free, l.sku, pc.code AS category
        FROM invoice_lines l
        LEFT JOIN variants v ON v.id = l.variant_id
        LEFT JOIN products p ON p.id = v.product_id
        LEFT JOIN product_categories pc ON pc.id = p.category_id
       WHERE l.invoice_id = ANY(${rows.map((r) => r.id)}::uuid[])
       ORDER BY l.invoice_id, l.line_number`;

    return rows.map((row) => {
      const own = lines.filter((line) => line.invoice_id === row.id);
      const total = num(row.total_cents);
      const igv = num(row.igv_cents);
      const foreign = row.currency !== 'PEN';
      const totalPen = foreign ? toFunctional(total, row.rate!) : total;
      const igvPen = foreign ? toFunctional(igv, row.rate!) : igv;
      const bases = own.map((line) => (line.is_free ? 0 : num(line.total_cents) - num(line.igv_cents)));
      const basesPen = foreign ? allocate(totalPen - igvPen, bases) : bases;
      const igvs = own.map((line) => (line.is_free ? 0 : num(line.igv_cents)));
      const igvsPen = foreign ? allocate(igvPen, igvs) : igvs;
      const credit = row.doc_type === 'nota_credito';
      const number = String(row.number);
      return {
        eventType: credit ? 'sales_credit_note.issued' : 'sales_invoice.issued',
        sourceType: 'invoice',
        sourceId: row.id,
        date: isoDate(row.d),
        description: `${row.series}-${number} · ${row.customer_name}`,
        dimensions: {
          docType: row.doc_type,
          channel: row.channel,
          currency: row.currency,
          ...(credit ? { reasonCode: row.note_reason_code } : {}),
        },
        amounts: { totalCents: totalPen, igvCents: igvPen, baseCents: totalPen - igvPen },
        items: own.map((line, index) => ({
          dimensions: {
            productCategory: line.category,
            itemKind: line.sku === null ? 'service' : 'goods',
            igvAffectation: line.igv_affectation_code,
          },
          amounts: {
            baseCents: basesPen[index]!,
            igvCents: igvsPen[index]!,
            totalCents: basesPen[index]! + igvsPen[index]!,
          },
        })),
        accounts: {},
        party: partyOf(row.customer_doc_type, row.customer_doc_number, row.customer_name),
        document: { typeCode: row.sunat_doc_code, series: row.series, number, date: isoDate(row.d) },
        costCenterId: null,
        original: foreign
          ? {
              currency: row.currency,
              exchangeRate: row.rate!,
              amounts: { totalCents: total, igvCents: igv, baseCents: total - igv },
            }
          : null,
      } satisfies PostingFacts;
    });
  }

  // ─── Inventario: documentos contabilizados con costo (salidas, entradas, ajustes) ───

  private async inventoryDocuments(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        type: string;
        number: string;
        warehouse: string | null;
        in_cost: bigint;
        out_cost: bigint;
        revalued: bigint;
        revaluation: bigint;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT d.id, (d.occurred_at AT TIME ZONE 'America/Lima')::date AS d, d.type::text AS type, d.number,
                 w.code AS warehouse,
                 COALESCE(SUM(m.total_cost_cents) FILTER (WHERE m.direction = 'in'), 0)::bigint AS in_cost,
                 COALESCE(SUM(m.total_cost_cents) FILTER (WHERE m.direction = 'out'), 0)::bigint AS out_cost,
                 COALESCE(SUM(m.total_cost_cents) FILTER (WHERE m.direction = 'none'), 0)::bigint AS revalued,
                 (SELECT COALESCE(SUM(l.value_cents), 0) FROM inventory_document_lines l
                   WHERE l.document_id = d.id)::bigint AS revaluation
            FROM inventory_documents d
            JOIN stock_movements m ON m.document_id = d.id
            LEFT JOIN warehouses w ON w.id = d.warehouse_id
           WHERE d.status = 'posted'
             AND d.type NOT IN ('status_change', 'relocation', 'transfer_out', 'transfer_in')
           GROUP BY d.id, w.code
          HAVING COALESCE(SUM(m.total_cost_cents), 0) > 0
              OR EXISTS (SELECT 1 FROM inventory_document_lines l WHERE l.document_id = d.id AND l.value_cents > 0)`,
        'inventory_document',
        cursor,
        limit,
      ),
    );
    return rows.map(
      (row) =>
        ({
          eventType: 'inventory.document',
          sourceType: 'inventory_document',
          sourceId: row.id,
          date: isoDate(row.d),
          description: `${row.number}${row.type in DOC_LABEL ? ` · ${DOC_LABEL[row.type]}` : ''}`,
          dimensions: { documentType: row.type, warehouse: row.warehouse },
          amounts: {
            inCostCents: num(row.in_cost),
            outCostCents: num(row.out_cost),
            // Revaloración de costo: lo que no subió el inventario es costo de lo ya vendido.
            revaluedCents: num(row.revalued),
            costOfSalesCents: num(row.revaluation) - num(row.revalued),
            revaluationCents: num(row.revaluation),
          },
          items: [],
          accounts: {},
          party: null,
          document: null,
          costCenterId: null,
          original: null,
        }) satisfies PostingFacts,
    );
  }

  // ─── Compras: facturas de proveedor registradas y aprobadas ───

  private async supplierInvoices(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        sunat_doc_code: string;
        series: string;
        number: string;
        issue_date: Date;
        currency: string;
        rate: string | null;
        igv_cents: bigint;
        total_cents: bigint;
        gives_tax_credit: boolean;
        has_po: boolean;
        category: string | null;
        category_account: string | null;
        cost_center_id: string | null;
        destination_account: string | null;
        document_type: string;
        document_number: string;
        legal_name: string;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT si.id,
                 GREATEST(si.issue_date, COALESCE(to_date(si.tax_period || '-01', 'YYYY-MM-DD'), si.issue_date)) AS d,
                 si.sunat_doc_code, si.series, si.number, si.issue_date, si.currency,
                 si.exchange_rate::text AS rate, si.igv_cents, si.total_cents, si.gives_tax_credit,
                 (si.purchase_order_id IS NOT NULL) AS has_po, ec.code AS category,
                 ec.account_code AS category_account,
                 COALESCE(si.cost_center_id, ec.default_cost_center_id) AS cost_center_id,
                 cc.destination_account_code AS destination_account,
                 s.document_type::text AS document_type, s.document_number, s.legal_name
            FROM supplier_invoices si
            JOIN suppliers s ON s.id = si.supplier_id
            LEFT JOIN expense_categories ec ON ec.id = si.expense_category_id
            LEFT JOIN cost_centers cc ON cc.id = COALESCE(si.cost_center_id, ec.default_cost_center_id)
           WHERE si.status NOT IN ('draft', 'cancelled')
             AND (si.approval_status IS NULL OR si.approval_status = 'approved')
             AND (si.currency = 'PEN' OR si.exchange_rate IS NOT NULL)`,
        'supplier_invoice',
        cursor,
        limit,
      ),
    );
    return rows.map((row) => {
      const total = num(row.total_cents);
      const igv = row.gives_tax_credit ? num(row.igv_cents) : 0;
      const foreign = row.currency !== 'PEN';
      const totalPen = foreign ? toFunctional(total, row.rate!) : total;
      const igvPen = foreign ? toFunctional(igv, row.rate!) : igv;
      const accounts: Record<string, string> = {};
      if (row.category_account !== null) accounts.purchase_account = row.category_account;
      if (row.destination_account !== null) accounts.destination = row.destination_account;
      return {
        eventType: 'supplier_invoice.registered',
        sourceType: 'supplier_invoice',
        sourceId: row.id,
        date: isoDate(row.d),
        description: `${row.series}-${row.number} · ${row.legal_name}`,
        dimensions: {
          hasPurchaseOrder: row.has_po ? 'true' : 'false',
          expenseCategory: row.category,
          currency: row.currency,
        },
        amounts: { totalCents: totalPen, igvCents: igvPen, costCents: totalPen - igvPen },
        items: [],
        accounts,
        party: partyOf(row.document_type, row.document_number, row.legal_name),
        document: {
          typeCode: row.sunat_doc_code,
          series: row.series,
          number: row.number,
          date: isoDate(row.issue_date),
        },
        costCenterId: row.cost_center_id,
        original: foreign
          ? {
              currency: row.currency,
              exchangeRate: row.rate!,
              amounts: { totalCents: total, igvCents: igv, costCents: total - igv },
            }
          : null,
      } satisfies PostingFacts;
    });
  }

  // ─── Tesorería: pagos a proveedores hechos ───

  private async supplierPayments(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        number: string;
        currency: string;
        amount_cents: bigint;
        rate: string | null;
        medium: string;
        bank_account: string | null;
        document_type: string;
        document_number: string;
        legal_name: string;
        invoices: bigint;
        payable_pen: bigint | null;
        doc_code: string | null;
        doc_series: string | null;
        doc_number: string | null;
        doc_date: Date | null;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT p.id, p.payment_date AS d, p.number, p.currency, p.amount_cents, p.exchange_rate::text AS rate,
                 p.medium::text AS medium, cba.accounting_account AS bank_account,
                 s.document_type::text AS document_type, s.document_number, s.legal_name,
                 inv.invoices, inv.payable_pen, inv.doc_code, inv.doc_series, inv.doc_number, inv.doc_date
            FROM supplier_payments p
            JOIN suppliers s ON s.id = p.supplier_id
            JOIN company_bank_accounts cba ON cba.id = p.company_bank_account_id
            LEFT JOIN LATERAL (
              SELECT COUNT(DISTINCT si.id) AS invoices,
                     SUM(CASE WHEN p.currency = 'PEN' THEN a.amount_cents
                              ELSE ROUND(a.amount_cents * COALESCE(si.exchange_rate, p.exchange_rate)) END)::bigint
                       AS payable_pen,
                     MIN(si.sunat_doc_code) AS doc_code, MIN(si.series) AS doc_series,
                     MIN(si.number) AS doc_number, MIN(si.issue_date) AS doc_date
                FROM payment_allocations a
                JOIN payable_installments pi ON pi.id = a.payable_installment_id
                JOIN payables pa ON pa.id = pi.payable_id
                LEFT JOIN supplier_invoices si ON si.id = pa.supplier_invoice_id
               WHERE a.payment_id = p.id) inv ON TRUE
           WHERE p.status IN ('sent', 'confirmed')
             AND (p.currency = 'PEN' OR p.exchange_rate IS NOT NULL)`,
        'supplier_payment',
        cursor,
        limit,
      ),
    );
    return rows.map((row) => {
      const amount = num(row.amount_cents);
      const foreign = row.currency !== 'PEN';
      const bankPen = foreign ? toFunctional(amount, row.rate!) : amount;
      const payablePen = row.payable_pen === null ? bankPen : num(row.payable_pen);
      const difference = bankPen - payablePen;
      const single = num(row.invoices) === 1 && row.doc_code !== null;
      return {
        eventType: 'supplier_payment.sent',
        sourceType: 'supplier_payment',
        sourceId: row.id,
        date: isoDate(row.d),
        description: `${row.number} · ${row.legal_name}`,
        dimensions: { currency: row.currency, medium: row.medium },
        amounts: {
          bankCents: bankPen,
          payableCents: payablePen,
          fxGainCents: difference < 0 ? -difference : 0,
          fxLossCents: difference > 0 ? difference : 0,
        },
        items: [],
        accounts: bankAccount(row.bank_account),
        party: partyOf(row.document_type, row.document_number, row.legal_name),
        document: single
          ? {
              typeCode: row.doc_code!,
              series: row.doc_series!,
              number: row.doc_number!,
              date: isoDate(row.doc_date!),
            }
          : null,
        costCenterId: null,
        original: foreign
          ? {
              currency: row.currency,
              exchangeRate: row.rate!,
              amounts: { bankCents: amount, payableCents: amount },
            }
          : null,
      } satisfies PostingFacts;
    });
  }

  // ─── DAM pagadas y conciliadas con el banco ───

  private async customsDeclarations(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        number: string;
        declared_on: Date;
        duties: bigint;
        igv: bigint;
        perception: bigint;
        total: bigint;
        bank_account: string | null;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT cd.id, cd.paid_on AS d, cd.number, cd.declared_on,
                 (cd.ad_valorem_cents + cd.isc_cents + cd.fees_cents + cd.other_cents)::bigint AS duties,
                 (cd.igv_cents + cd.ipm_cents)::bigint AS igv, cd.perception_cents AS perception,
                 cd.total_cents AS total, cba.accounting_account AS bank_account
            FROM customs_declarations cd
            JOIN LATERAL (
              SELECT r.statement_line_id FROM bank_reconciliations r
               WHERE r.match_type = 'customs_declaration' AND r.matched_entity_id = cd.id LIMIT 1) rec ON TRUE
            JOIN bank_statement_lines bl ON bl.id = rec.statement_line_id
            JOIN bank_statements bs ON bs.id = bl.statement_id
            JOIN company_bank_accounts cba ON cba.id = bs.company_bank_account_id
           WHERE cd.status = 'paid'`,
        'customs_declaration',
        cursor,
        limit,
      ),
    );
    return rows.map((row) => {
      // DAM `118-2026-10-012345`: serie = aduana; número = año, régimen y correlativo.
      const [office = '', ...rest] = row.number.split('-');
      return {
        eventType: 'customs_declaration.paid',
        sourceType: 'customs_declaration',
        sourceId: row.id,
        date: isoDate(row.d),
        description: `DAM ${row.number}`,
        dimensions: { customsOffice: office },
        amounts: {
          dutiesCents: num(row.duties),
          igvCents: num(row.igv),
          perceptionCents: num(row.perception),
          totalCents: num(row.total),
        },
        items: [],
        accounts: bankAccount(row.bank_account),
        party: { docType: '6', docNumber: SUNAT_RUC, name: 'SUNAT — Aduanas' },
        document: { typeCode: '50', series: office, number: rest.join(''), date: isoDate(row.declared_on) },
        costCenterId: null,
        original: null,
      } satisfies PostingFacts;
    });
  }

  // ─── Detracciones depositadas y conciliadas con el banco ───

  private async detractions(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        amount_cents: bigint;
        certificate_number: string | null;
        sunat_code: string;
        sunat_doc_code: string;
        series: string;
        number: string;
        issue_date: Date;
        document_type: string;
        document_number: string;
        legal_name: string;
        bank_account: string | null;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT dd.id, dd.deposited_at AS d, dd.amount_cents, dd.certificate_number, dt.sunat_code,
                 si.sunat_doc_code, si.series, si.number, si.issue_date,
                 s.document_type::text AS document_type, s.document_number, s.legal_name,
                 cba.accounting_account AS bank_account
            FROM detractions dd
            JOIN detraction_types dt ON dt.id = dd.detraction_type_id
            JOIN supplier_invoices si ON si.id = dd.supplier_invoice_id
            JOIN suppliers s ON s.id = si.supplier_id
            JOIN LATERAL (
              SELECT r.statement_line_id FROM bank_reconciliations r
               WHERE r.match_type = 'detraction' AND r.matched_entity_id = dd.id LIMIT 1) rec ON TRUE
            JOIN bank_statement_lines bl ON bl.id = rec.statement_line_id
            JOIN bank_statements bs ON bs.id = bl.statement_id
            JOIN company_bank_accounts cba ON cba.id = bs.company_bank_account_id
           WHERE dd.status = 'deposited' AND dd.deposited_at IS NOT NULL`,
        'detraction',
        cursor,
        limit,
      ),
    );
    return rows.map(
      (row) =>
        ({
          eventType: 'detraction.deposited',
          sourceType: 'detraction',
          sourceId: row.id,
          date: isoDate(row.d),
          description: `${row.certificate_number ?? 'sin constancia'} · ${row.series}-${row.number} · ${row.legal_name}`,
          dimensions: { detractionCode: row.sunat_code },
          amounts: { amountCents: num(row.amount_cents) },
          items: [],
          accounts: bankAccount(row.bank_account),
          party: partyOf(row.document_type, row.document_number, row.legal_name),
          document: {
            typeCode: row.sunat_doc_code,
            series: row.series,
            number: row.number,
            date: isoDate(row.issue_date),
          },
          costCenterId: null,
          original: null,
        }) satisfies PostingFacts,
    );
  }

  // ─── Liquidaciones de Culqi depositadas y conciliadas con la línea del banco ───

  private async settlements(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        provider: string;
        external_id: string;
        currency: string;
        rate: string | null;
        gross_cents: bigint;
        fees_cents: bigint;
        fees_tax_cents: bigint;
        refunds_cents: bigint;
        chargebacks_cents: bigint;
        net_cents: bigint;
        bank_account: string | null;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT * FROM (
            SELECT ps.id, bl.line_date AS d, ps.provider, ps.external_id, ps.currency,
                   CASE WHEN ps.currency = 'PEN' THEN NULL ELSE ${SUNAT_RATE(Prisma.sql`bl.line_date`)} END AS rate,
                   ps.gross_cents, ps.fees_cents, ps.fees_tax_cents, ps.refunds_cents, ps.chargebacks_cents,
                   ps.net_cents, cba.accounting_account AS bank_account
              FROM psp_settlements ps
              JOIN bank_statement_lines bl ON bl.id = ps.bank_statement_line_id
              JOIN bank_statements bs ON bs.id = bl.statement_id
              JOIN company_bank_accounts cba ON cba.id = bs.company_bank_account_id
             WHERE ps.status = 'deposited') q
           WHERE q.currency = 'PEN' OR q.rate IS NOT NULL`,
        'psp_settlement',
        cursor,
        limit,
      ),
    );
    return rows.map((row) => {
      const foreign = row.currency !== 'PEN';
      const pen = (cents: number) => (foreign ? toFunctional(cents, row.rate!) : cents);
      const fees = pen(num(row.fees_cents));
      const feesTax = pen(num(row.fees_tax_cents));
      const chargebacks = pen(num(row.chargebacks_cents));
      const net = pen(num(row.net_cents));
      const original = {
        netCents: num(row.net_cents),
        feesCents: num(row.fees_cents),
        feesTaxCents: num(row.fees_tax_cents),
        chargebacksCents: num(row.chargebacks_cents),
        receivableCents: num(row.gross_cents) - num(row.refunds_cents),
      };
      return {
        eventType: 'psp_settlement.deposited',
        sourceType: 'psp_settlement',
        sourceId: row.id,
        date: isoDate(row.d),
        description: `${row.provider} ${row.external_id}`,
        dimensions: { provider: row.provider, currency: row.currency },
        // Lo que se cobra se calcula como la suma: así el asiento cuadra también al convertir.
        amounts: {
          netCents: net,
          feesCents: fees,
          feesTaxCents: feesTax,
          chargebacksCents: chargebacks,
          receivableCents: net + fees + feesTax + chargebacks,
        },
        items: [],
        accounts: bankAccount(row.bank_account),
        party: null,
        document: null,
        costCenterId: null,
        original: foreign ? { currency: row.currency, exchangeRate: row.rate!, amounts: original } : null,
      } satisfies PostingFacts;
    });
  }

  // ─── Banco: líneas conciliadas con conceptos sin documento ───

  private async bankLines(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        description: string;
        reference: string | null;
        currency: string;
        rate: string | null;
        bank_account: string | null;
        bank_name: string;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT * FROM (
            SELECT bl.id, bl.line_date AS d, bl.description, bl.reference, cba.currency, cba.bank_name,
                   CASE WHEN cba.currency = 'PEN' THEN NULL ELSE ${SUNAT_RATE(Prisma.sql`bl.line_date`)} END AS rate,
                   cba.accounting_account AS bank_account
              FROM bank_statement_lines bl
              JOIN bank_statements bs ON bs.id = bl.statement_id
              JOIN company_bank_accounts cba ON cba.id = bs.company_bank_account_id
             WHERE bl.status = 'reconciled'
               AND EXISTS (SELECT 1 FROM bank_reconciliations r
                            WHERE r.statement_line_id = bl.id AND r.matched_entity_id IS NULL)) q
           WHERE q.currency = 'PEN' OR q.rate IS NOT NULL`,
        'bank_statement_line',
        cursor,
        limit,
      ),
    );
    if (rows.length === 0) return [];
    const matches = await this.prisma.$queryRaw<
      { statement_line_id: string; match_type: string; amount_cents: bigint }[]
    >`
      SELECT statement_line_id, match_type, amount_cents FROM bank_reconciliations
       WHERE matched_entity_id IS NULL AND statement_line_id = ANY(${rows.map((r) => r.id)}::uuid[])
       ORDER BY statement_line_id, id`;
    return rows.map(
      (row) =>
        ({
          eventType: 'bank.concepts',
          sourceType: 'bank_statement_line',
          sourceId: row.id,
          date: isoDate(row.d),
          description: `${row.bank_name} ${row.reference ?? ''} ${row.description}`
            .replace(/\s+/g, ' ')
            .trim(),
          dimensions: { currency: row.currency },
          amounts: {},
          items: matches
            .filter((m) => m.statement_line_id === row.id)
            .map((m) => ({
              dimensions: { matchType: m.match_type },
              amounts: {
                amountCents:
                  row.currency === 'PEN' ? num(m.amount_cents) : toFunctional(num(m.amount_cents), row.rate!),
              },
            })),
          accounts: bankAccount(row.bank_account),
          party: null,
          document: null,
          costCenterId: null,
          original: null,
        }) satisfies PostingFacts,
    );
  }

  // ─── Tienda física: turnos de caja cerrados (doc 19 §5) ───

  private async posSessions(cursor: SourceCursor | null, limit: number): Promise<PostingFacts[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        d: Date;
        number: string;
        register: string;
        warehouse: string;
        cashier: string;
        sales: bigint | null;
        returns: bigint | null;
        cash_in: bigint | null;
        cash_out: bigint | null;
        pay_in: bigint | null;
        pay_out: bigint | null;
        deposit: bigint;
        difference: bigint;
      }[]
    >(
      page(
        Prisma.sql`
          SELECT s.id, (s.closed_at AT TIME ZONE 'America/Lima')::date AS d, s.number, r.code AS register,
                 w.code AS warehouse, s.cashier_name AS cashier,
                 (SELECT sum(total_cents) FROM pos_sales WHERE session_id = s.id) AS sales,
                 (SELECT sum(amount_cents) FROM pos_returns WHERE session_id = s.id) AS returns,
                 (SELECT sum(p.amount_cents) FROM pos_payments p JOIN pos_sales v ON v.id = p.sale_id
                   WHERE v.session_id = s.id AND p.medium = 'cash') AS cash_in,
                 (SELECT sum(f.amount_cents) FROM pos_refunds f JOIN pos_returns t ON t.id = f.return_id
                   WHERE t.session_id = s.id AND f.medium = 'cash') AS cash_out,
                 (SELECT sum(amount_cents) FROM pos_cash_movements WHERE session_id = s.id AND kind = 'pay_in') AS pay_in,
                 (SELECT sum(amount_cents) FROM pos_cash_movements WHERE session_id = s.id AND kind = 'pay_out') AS pay_out,
                 s.deposit_cents AS deposit, s.difference_cents AS difference
            FROM pos_sessions s
            JOIN pos_registers r ON r.id = s.register_id
            JOIN warehouses w ON w.id = r.warehouse_id
           WHERE s.status = 'closed'`,
        'pos_session',
        cursor,
        limit,
      ),
    );
    if (rows.length === 0) return [];
    // Por adquirente: lo cobrado con tarjeta o billetera menos lo devuelto por ese medio.
    const providers = await this.prisma.$queryRaw<{ session_id: string; provider: string; amount: bigint }[]>`
      SELECT q.session_id, q.provider, sum(q.amount)::bigint AS amount FROM (
        SELECT v.session_id, p.provider, p.amount_cents AS amount
          FROM pos_payments p JOIN pos_sales v ON v.id = p.sale_id
         WHERE p.provider IS NOT NULL AND v.session_id = ANY(${rows.map((r) => r.id)}::uuid[])
        UNION ALL
        SELECT t.session_id, p.provider, -f.amount_cents
          FROM pos_refunds f JOIN pos_returns t ON t.id = f.return_id JOIN pos_payments p ON p.id = f.payment_id
         WHERE t.session_id = ANY(${rows.map((r) => r.id)}::uuid[])) q
       GROUP BY q.session_id, q.provider
      HAVING sum(q.amount) <> 0
       ORDER BY q.session_id, q.provider`;
    return rows.map((row) => {
      const difference = num(row.difference);
      return {
        eventType: 'pos_session.closed',
        sourceType: 'pos_session',
        sourceId: row.id,
        date: isoDate(row.d),
        description: `${row.number} caja ${row.register} (${row.cashier})`,
        dimensions: { register: row.register, warehouse: row.warehouse },
        amounts: {
          cashCents: num(row.cash_in) - num(row.cash_out),
          salesCents: num(row.sales) - num(row.returns),
          depositCents: num(row.deposit),
          payInCents: num(row.pay_in),
          payOutCents: num(row.pay_out),
          overageCents: Math.max(difference, 0),
          shortageCents: Math.max(-difference, 0),
        },
        items: providers
          .filter((p) => p.session_id === row.id)
          .map((p) => ({ dimensions: { provider: p.provider }, amounts: { amountCents: num(p.amount) } })),
        accounts: {},
        party: null,
        document: null,
        costCenterId: null,
        original: null,
      } satisfies PostingFacts;
    });
  }

  // ─── Extornos: el documento dejó de corresponder ───

  async toReverse(limit: number): Promise<ReversalCandidate[]> {
    return this.prisma.$queryRaw<ReversalCandidate[]>`
      SELECT je.id AS "entryId",
             CASE je.source_type
               WHEN 'supplier_invoice' THEN 'Factura de proveedor anulada'
               WHEN 'supplier_payment' THEN 'Pago fallido o anulado'
               WHEN 'detraction' THEN 'Depósito de detracción sin conciliar'
               WHEN 'customs_declaration' THEN 'Pago de la DAM sin conciliar'
               WHEN 'psp_settlement' THEN 'Liquidación desenlazada del banco'
               ELSE 'Conciliación bancaria deshecha'
             END AS reason
        FROM journal_entries je
       WHERE je.is_automatic AND je.reversal_of_id IS NULL AND je.status = 'posted'
         AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_id = je.id)
         AND (
           (je.source_type = 'supplier_invoice' AND EXISTS (
              SELECT 1 FROM supplier_invoices x WHERE x.id = je.source_id AND x.status = 'cancelled'))
           OR (je.source_type = 'supplier_payment' AND EXISTS (
              SELECT 1 FROM supplier_payments x WHERE x.id = je.source_id AND x.status IN ('failed', 'voided')))
           OR (je.source_type = 'detraction' AND NOT EXISTS (
              SELECT 1 FROM detractions x JOIN bank_reconciliations r
                       ON r.matched_entity_id = x.id AND r.match_type = 'detraction'
               WHERE x.id = je.source_id AND x.status = 'deposited'))
           OR (je.source_type = 'customs_declaration' AND NOT EXISTS (
              SELECT 1 FROM bank_reconciliations r
               WHERE r.match_type = 'customs_declaration' AND r.matched_entity_id = je.source_id))
           OR (je.source_type = 'psp_settlement' AND NOT EXISTS (
              SELECT 1 FROM psp_settlements x
               WHERE x.id = je.source_id AND x.status = 'deposited' AND x.bank_statement_line_id IS NOT NULL))
           OR (je.source_type = 'bank_statement_line' AND NOT EXISTS (
              SELECT 1 FROM bank_statement_lines x
               WHERE x.id = je.source_id AND x.status = 'reconciled'
                 AND EXISTS (SELECT 1 FROM bank_reconciliations r
                              WHERE r.statement_line_id = x.id AND r.matched_entity_id IS NULL))))
       ORDER BY je.entry_date, je.id
       LIMIT ${limit}`;
  }

  // ─── Lo que espera un paso previo (bloquea el cierre del mes) ───

  async waiting(from: IsoDate, to: IsoDate): Promise<WaitingDocuments[]> {
    const rows = await this.prisma.$queryRaw<
      { source_type: WaitingDocuments['sourceType']; label: string; count: bigint; oldest: Date | null }[]
    >`
      WITH w AS (
        SELECT 'invoice' AS source_type, 'Comprobantes de venta sin respuesta de SUNAT' AS label, i.issue_date AS d
          FROM invoices i WHERE i.status IN ('queued', 'sent')
        UNION ALL
        SELECT 'inventory_document', 'Ajustes de inventario por aprobar',
               (d.occurred_at AT TIME ZONE 'America/Lima')::date
          FROM inventory_documents d WHERE d.status = 'pending_approval'
        UNION ALL
        SELECT 'supplier_invoice', 'Facturas de proveedor por aprobar (o rechazadas)', si.issue_date
          FROM supplier_invoices si
         WHERE si.status NOT IN ('draft', 'cancelled') AND si.approval_status IN ('pending', 'rejected')
        UNION ALL
        SELECT 'detraction', 'Detracciones depositadas sin conciliar con el banco', dd.deposited_at
          FROM detractions dd
         WHERE dd.status = 'deposited' AND dd.deposited_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM bank_reconciliations r
                            WHERE r.match_type = 'detraction' AND r.matched_entity_id = dd.id)
        UNION ALL
        SELECT 'customs_declaration', 'DAM pagadas sin conciliar con el banco', cd.paid_on
          FROM customs_declarations cd
         WHERE cd.status = 'paid'
           AND NOT EXISTS (SELECT 1 FROM bank_reconciliations r
                            WHERE r.match_type = 'customs_declaration' AND r.matched_entity_id = cd.id)
        UNION ALL
        SELECT 'psp_settlement', 'Liquidaciones de Culqi depositadas sin conciliar con el banco',
               (ps.deposited_at AT TIME ZONE 'America/Lima')::date
          FROM psp_settlements ps
         WHERE ps.status = 'deposited' AND ps.bank_statement_line_id IS NULL
        UNION ALL
        SELECT 'bank_statement_line', 'Líneas del extracto bancario sin conciliar', bl.line_date
          FROM bank_statement_lines bl WHERE bl.status = 'unreconciled'
        UNION ALL
        SELECT 'bank_statement_line', 'Movimientos en dólares sin tipo de cambio SUNAT', bl.line_date
          FROM bank_statement_lines bl
          JOIN bank_statements bs ON bs.id = bl.statement_id
          JOIN company_bank_accounts cba ON cba.id = bs.company_bank_account_id
         WHERE bl.status = 'reconciled' AND cba.currency <> 'PEN'
           AND ${SUNAT_RATE(Prisma.sql`bl.line_date`)} IS NULL
      )
      SELECT source_type, label, COUNT(*)::bigint AS count, MIN(d) AS oldest
        FROM w WHERE d BETWEEN ${from}::date AND ${to}::date
       GROUP BY source_type, label
       ORDER BY source_type, label`;
    return rows.map((row) => ({
      sourceType: row.source_type,
      label: row.label,
      count: num(row.count),
      oldest: row.oldest === null ? null : isoDate(row.oldest),
    }));
  }
}
