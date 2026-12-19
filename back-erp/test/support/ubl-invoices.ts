/**
 * Factura electrónica UBL 2.1 (formato SUNAT) de un proveedor, para pruebas. Los montos son en
 * céntimos; el XML lleva soles con 2 decimales como lo emiten los PSE.
 */
export interface UblLineSpec {
  readonly description: string;
  readonly quantity: string;
  /** Valor unitario sin IGV ("100.00"). */
  readonly unitValue: string;
  readonly lineExtensionCents: number;
  readonly igvCents: number;
  readonly sellersItemCode?: string;
  readonly gtin?: string;
  readonly affectation?: string;
}

export interface UblInvoiceSpec {
  readonly id: string;
  readonly issueDate: string;
  readonly dueDate?: string;
  readonly currency?: string;
  readonly supplierRuc: string;
  readonly supplierName?: string;
  readonly customerRuc: string;
  readonly lines: readonly UblLineSpec[];
  /** Por defecto, contado. */
  readonly credit?: { readonly installments: readonly { amountCents: number; dueDate: string }[] };
  readonly detraction?: {
    readonly code: string;
    readonly percent: string;
    readonly amountCents: number;
    readonly account?: string;
  };
  /** Para probar totales que no cuadran. */
  readonly payableOverrideCents?: number;
}

const money = (cents: number) => (cents / 100).toFixed(2);

export function ublInvoiceXml(spec: UblInvoiceSpec): string {
  const currency = spec.currency ?? 'PEN';
  const extension = spec.lines.reduce((sum, line) => sum + line.lineExtensionCents, 0);
  const igv = spec.lines.reduce((sum, line) => sum + line.igvCents, 0);
  const taxable = spec.lines
    .filter((line) => (line.affectation ?? '10') === '10')
    .reduce((s, l) => s + l.lineExtensionCents, 0);
  const exonerated = extension - taxable;
  const total = extension + igv;
  const payable = spec.payableOverrideCents ?? total;
  const net = total - (spec.detraction?.amountCents ?? 0);

  const terms: string[] = [];
  if (spec.detraction !== undefined) {
    terms.push(`<cac:PaymentMeans><cbc:ID>Detraccion</cbc:ID><cbc:PaymentMeansCode>001</cbc:PaymentMeansCode>
      <cac:PayeeFinancialAccount><cbc:ID>${spec.detraction.account ?? '00-000-123456'}</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>`);
    terms.push(`<cac:PaymentTerms><cbc:ID>Detraccion</cbc:ID><cbc:PaymentMeansID>${spec.detraction.code}</cbc:PaymentMeansID>
      <cbc:PaymentPercent>${spec.detraction.percent}</cbc:PaymentPercent><cbc:Amount currencyID="PEN">${money(spec.detraction.amountCents)}</cbc:Amount></cac:PaymentTerms>`);
  }
  if (spec.credit === undefined) {
    terms.push(
      '<cac:PaymentTerms><cbc:ID>FormaPago</cbc:ID><cbc:PaymentMeansID>Contado</cbc:PaymentMeansID></cac:PaymentTerms>',
    );
  } else {
    terms.push(`<cac:PaymentTerms><cbc:ID>FormaPago</cbc:ID><cbc:PaymentMeansID>Credito</cbc:PaymentMeansID>
      <cbc:Amount currencyID="${currency}">${money(net)}</cbc:Amount></cac:PaymentTerms>`);
    spec.credit.installments.forEach((installment, index) => {
      terms.push(`<cac:PaymentTerms><cbc:ID>FormaPago</cbc:ID><cbc:PaymentMeansID>Cuota${String(index + 1).padStart(3, '0')}</cbc:PaymentMeansID>
        <cbc:Amount currencyID="${currency}">${money(installment.amountCents)}</cbc:Amount><cbc:PaymentDueDate>${installment.dueDate}</cbc:PaymentDueDate></cac:PaymentTerms>`);
    });
  }

  const subtotal = (base: number, tax: number, scheme: string, name: string, code: string) =>
    `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="${currency}">${money(base)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${currency}">${money(tax)}</cbc:TaxAmount>
      <cac:TaxCategory><cac:TaxScheme><cbc:ID>${scheme}</cbc:ID><cbc:Name>${name}</cbc:Name><cbc:TaxTypeCode>${code}</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;

  const lines = spec.lines
    .map((line, index) => {
      const affectation = line.affectation ?? '10';
      const scheme = affectation === '10' ? ['1000', 'IGV', 'VAT'] : ['9997', 'EXO', 'VAT'];
      return `<cac:InvoiceLine>
    <cbc:ID>${index + 1}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="NIU">${line.quantity}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${currency}">${money(line.lineExtensionCents)}</cbc:LineExtensionAmount>
    <cac:TaxTotal><cbc:TaxAmount currencyID="${currency}">${money(line.igvCents)}</cbc:TaxAmount>
      <cac:TaxSubtotal><cbc:TaxableAmount currencyID="${currency}">${money(line.lineExtensionCents)}</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="${currency}">${money(line.igvCents)}</cbc:TaxAmount>
        <cac:TaxCategory><cbc:Percent>18.00</cbc:Percent><cbc:TaxExemptionReasonCode>${affectation}</cbc:TaxExemptionReasonCode>
          <cac:TaxScheme><cbc:ID>${scheme[0]}</cbc:ID><cbc:Name>${scheme[1]}</cbc:Name><cbc:TaxTypeCode>${scheme[2]}</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory>
      </cac:TaxSubtotal></cac:TaxTotal>
    <cac:Item><cbc:Description><![CDATA[${line.description}]]></cbc:Description>
      ${line.sellersItemCode === undefined ? '' : `<cac:SellersItemIdentification><cbc:ID>${line.sellersItemCode}</cbc:ID></cac:SellersItemIdentification>`}
      ${line.gtin === undefined ? '' : `<cac:StandardItemIdentification><cbc:ID schemeID="GTIN">${line.gtin}</cbc:ID></cac:StandardItemIdentification>`}
    </cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="${currency}">${line.unitValue}</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
  xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent><!-- firma digital --></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>2.0</cbc:CustomizationID>
  <cbc:ID>${spec.id}</cbc:ID>
  <cbc:IssueDate>${spec.issueDate}</cbc:IssueDate>
  ${spec.dueDate === undefined ? '' : `<cbc:DueDate>${spec.dueDate}</cbc:DueDate>`}
  <cbc:InvoiceTypeCode listID="0101">01</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty><cac:Party>
    <cac:PartyIdentification><cbc:ID schemeID="6">${spec.supplierRuc}</cbc:ID></cac:PartyIdentification>
    <cac:PartyLegalEntity><cbc:RegistrationName><![CDATA[${spec.supplierName ?? 'Proveedor S.A.C.'}]]></cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party>
    <cac:PartyIdentification><cbc:ID schemeID="6">${spec.customerRuc}</cbc:ID></cac:PartyIdentification>
  </cac:Party></cac:AccountingCustomerParty>
  ${terms.join('\n  ')}
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currency}">${money(igv)}</cbc:TaxAmount>
    ${taxable > 0 ? subtotal(taxable, igv, '1000', 'IGV', 'VAT') : ''}
    ${exonerated > 0 ? subtotal(exonerated, 0, '9997', 'EXO', 'VAT') : ''}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${currency}">${money(extension)}</cbc:LineExtensionAmount>
    <cbc:TaxInclusiveAmount currencyID="${currency}">${money(total)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${currency}">${money(payable)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  ${lines}
</Invoice>`;
}
