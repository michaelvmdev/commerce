import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type ElectronicDocument, type ElectronicInvoicing } from '../../application/ports';
import { type SubmissionOutcome } from '../../domain/invoice';

/** Catálogo 06 de SUNAT (tipo de documento de identidad). */
const IDENTITY_CODES: Readonly<Record<string, string>> = { dni: '1', ce: '4', ruc: '6', passport: '7' };

const soles = (cents: number): string => (cents / 100).toFixed(2);

/**
 * PSE/OSE **falso** mientras no se elige el proveedor (CLAUDE.md, «Pendiente de decidir»): acepta
 * todo al instante y arma el hash y el texto del QR como lo haría SUNAT, sin PDF ni XML. Para
 * probar otros caminos, `simulate()` encola los siguientes resultados (solo pruebas).
 */
@Injectable()
export class FakeElectronicInvoicing implements ElectronicInvoicing {
  readonly provider = 'fake';
  private readonly scripted: SubmissionOutcome['kind'][] = [];

  simulate(...kinds: SubmissionOutcome['kind'][]): void {
    this.scripted.push(...kinds);
  }

  async submit(document: ElectronicDocument): Promise<SubmissionOutcome> {
    return this.answer(document);
  }

  async status(document: ElectronicDocument): Promise<SubmissionOutcome> {
    return this.answer(document);
  }

  private answer({ issuer, invoice, sunatDocCode }: ElectronicDocument): SubmissionOutcome {
    const externalId = `fake-${sunatDocCode}-${invoice.series}-${invoice.number}`;
    const kind = this.scripted.shift() ?? 'accepted';
    if (kind === 'failed') return { kind, message: 'PSE simulado no disponible' };
    if (kind === 'pending') return { kind, provider: this.provider, externalId };
    if (kind === 'rejected') {
      return { kind, provider: this.provider, externalId, code: '2800', message: 'Rechazo simulado' };
    }
    const hashCode = createHash('sha256')
      .update(
        `${issuer.ruc}|${sunatDocCode}|${invoice.series}|${invoice.number}|${invoice.totals.totalCents}`,
      )
      .digest('base64')
      .slice(0, 28);
    const qrText = [
      issuer.ruc,
      sunatDocCode,
      invoice.series,
      String(invoice.number),
      soles(invoice.totals.igvCents),
      soles(invoice.totals.totalCents),
      invoice.issueDate,
      IDENTITY_CODES[invoice.customer.documentType] ?? '0',
      invoice.customer.documentNumber,
      hashCode,
    ].join('|');
    return {
      kind,
      ack: {
        provider: this.provider,
        externalId,
        code: '0',
        message: kind === 'observed' ? 'Aceptado con observaciones (simulado)' : 'Aceptado (simulado)',
        hashCode,
        qrText,
        pdfUrl: null,
        xmlUrl: null,
        cdrUrl: null,
      },
    };
  }
}
