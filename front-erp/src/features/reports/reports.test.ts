import { describe, expect, it } from 'vitest';
import { TAX_BUCKET, dateParam, reportTabs } from './reports';

describe('reports', () => {
  it('keeps only well-formed dates from the URL', () => {
    expect(dateParam('2026-12-01')).toBe('2026-12-01');
    expect(dateParam('01/12/2026')).toBeUndefined();
    expect(dateParam(undefined)).toBeUndefined();
  });

  it('marks the active tab', () => {
    expect(
      reportTabs('/reportes/igv')
        .filter((tab) => tab.active)
        .map((tab) => tab.href),
    ).toEqual(['/reportes/igv']);
  });

  it('labels the billing document types of the IGV buckets', () => {
    expect(TAX_BUCKET.factura).toBe('Facturas');
    expect(TAX_BUCKET.nota_credito).toBe('Notas de crédito');
  });
});
