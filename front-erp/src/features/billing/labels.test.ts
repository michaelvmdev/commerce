import { describe, expect, it } from 'vitest';
import { BILLING_STATUS, PENDING_SUNAT, igvAffectationLabel } from './labels';

describe('billing labels', () => {
  it('names the IGV affectation of SUNAT catalogue 07', () => {
    expect(igvAffectationLabel('10')).toBe('Gravado');
    expect(igvAffectationLabel('15')).toBe('Gravado gratuito');
    expect(igvAffectationLabel('20')).toBe('Exonerado');
    expect(igvAffectationLabel('21')).toBe('Exonerado gratuito');
    expect(igvAffectationLabel('30')).toBe('Inafecto');
    expect(igvAffectationLabel('31')).toBe('Inafecto gratuito');
    expect(igvAffectationLabel('40')).toBe('Exportación');
    expect(igvAffectationLabel('99')).toBe('99');
  });

  it('retries only what still waits for SUNAT', () => {
    expect([...PENDING_SUNAT]).toEqual(['queued', 'sent']);
    expect(BILLING_STATUS.queued?.[0]).toBe('Por enviar');
  });
});
