import {
  approvalConditionsMatch,
  approvalDecidedV1,
  approvalPoliciesChangedV1,
  approvalRequestedV1,
  approvalWithdrawnV1,
  createIntegrationEvent,
  parseIntegrationEvent,
  selectApprovalPolicy,
} from './index';

const meta = { eventId: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b', occurredAt: '2026-12-17T15:00:00.000Z' };
const REQUEST_ID = '0193a1b2-c3d4-7e5f-8a6b-000000000101';
const USER = { userId: '0193a1b2-c3d4-7e5f-8a6b-000000000201', name: 'Mía Marketing' };

describe('condiciones de aprobación', () => {
  it('sin condiciones aplica siempre', () => {
    expect(approvalConditionsMatch({}, { amountCents: null, discountPercent: null })).toBe(true);
  });

  it('compara montos con límites incluidos', () => {
    const conditions = { minAmountCents: 500_000, maxAmountCents: 999_999 };
    expect(approvalConditionsMatch(conditions, { amountCents: 500_000, discountPercent: null })).toBe(true);
    expect(approvalConditionsMatch(conditions, { amountCents: 999_999, discountPercent: null })).toBe(true);
    expect(approvalConditionsMatch(conditions, { amountCents: 499_999, discountPercent: null })).toBe(false);
    expect(approvalConditionsMatch(conditions, { amountCents: 1_000_000, discountPercent: null })).toBe(
      false,
    );
  });

  it('trata lo desconocido con prudencia: sin tope supera el mínimo y ningún máximo', () => {
    expect(approvalConditionsMatch({ minAmountCents: 1 }, { amountCents: null, discountPercent: 0 })).toBe(
      true,
    );
    expect(approvalConditionsMatch({ maxAmountCents: 1 }, { amountCents: null, discountPercent: 0 })).toBe(
      false,
    );
    expect(
      approvalConditionsMatch({ minDiscountPercent: 30 }, { amountCents: 0, discountPercent: null }),
    ).toBe(true);
  });

  it('el descuento desde el umbral (incluido) exige aprobación', () => {
    const conditions = { minDiscountPercent: 30 };
    expect(approvalConditionsMatch(conditions, { amountCents: null, discountPercent: 30 })).toBe(true);
    expect(approvalConditionsMatch(conditions, { amountCents: null, discountPercent: 29.99 })).toBe(false);
  });
});

describe('selección de la política', () => {
  const policy = (
    name: string,
    priority: number,
    extra: Partial<Parameters<typeof selectApprovalPolicy>[0][0]> = {},
  ) => ({
    name,
    priority,
    conditions: {},
    validFrom: null,
    validTo: null,
    ...extra,
  });

  it('gana la de mayor prioridad entre las que aplican; a igual prioridad, por nombre', () => {
    const policies = [
      policy('B menor', 10, { conditions: { maxAmountCents: 499_999 } }),
      policy('Z mayor', 20, { conditions: { minAmountCents: 500_000 } }),
      policy('A también menor', 10, { conditions: { maxAmountCents: 499_999 } }),
    ];
    const facts = (amountCents: number) => ({ amountCents, discountPercent: null });
    expect(selectApprovalPolicy(policies, facts(600_000), '2026-12-17')?.name).toBe('Z mayor');
    expect(selectApprovalPolicy(policies, facts(100), '2026-12-17')?.name).toBe('A también menor');
  });

  it('respeta la vigencia (fechas de Lima incluidas) y devuelve null si ninguna aplica', () => {
    const policies = [policy('Diciembre', 1, { validFrom: '2026-12-01', validTo: '2026-12-31' })];
    const facts = { amountCents: 1, discountPercent: 1 };
    expect(selectApprovalPolicy(policies, facts, '2026-12-31')?.name).toBe('Diciembre');
    expect(selectApprovalPolicy(policies, facts, '2027-01-01')).toBeNull();
    expect(selectApprovalPolicy(policies, facts, '2026-11-30')).toBeNull();
  });
});

describe('eventos de aprobaciones', () => {
  it('valida la solicitud del e-commerce y su retiro', () => {
    const requested = createIntegrationEvent(approvalRequestedV1, meta, {
      requestId: REQUEST_ID,
      documentType: 'ecommerce_promotion',
      documentId: 'promo-1',
      documentVersion: 3,
      requestedBy: USER,
      title: 'Promoción CYBER-50',
      summary: [{ label: 'Descuento', value: '50 %' }],
      facts: { amountCents: null, currency: 'PEN', discountPercent: 50 },
      requestedAt: '2026-12-17T15:00:00.000Z',
    });
    expect(parseIntegrationEvent(requested)).toMatchObject({ ok: true });
    expect(
      parseIntegrationEvent({ ...requested, payload: { ...requested.payload, documentType: 'Promo!' } }),
    ).toMatchObject({ ok: false });

    const withdrawn = createIntegrationEvent(approvalWithdrawnV1, meta, {
      requestId: REQUEST_ID,
      documentType: 'ecommerce_promotion',
      documentId: 'promo-1',
      withdrawnBy: USER,
      reason: null,
      withdrawnAt: '2026-12-17T16:00:00.000Z',
    });
    expect(withdrawn.producer).toBe('ecommerce');
    expect(parseIntegrationEvent(withdrawn)).toMatchObject({ ok: true });
  });

  it('valida la decisión y la foto de políticas del ERP', () => {
    const decided = createIntegrationEvent(approvalDecidedV1, meta, {
      requestId: REQUEST_ID,
      documentType: 'ecommerce_promotion',
      documentId: 'promo-1',
      documentVersion: 3,
      outcome: 'approved',
      automatic: false,
      decidedBy: USER,
      comment: 'Ok por campaña',
      decidedAt: '2026-12-17T17:00:00.000Z',
    });
    expect(decided.producer).toBe('erp');
    expect(parseIntegrationEvent(decided)).toMatchObject({ ok: true });

    const policies = createIntegrationEvent(approvalPoliciesChangedV1, meta, {
      documentType: 'ecommerce_promotion',
      policies: [
        {
          policyId: '0193a1b2-c3d4-7e5f-8a6b-000000000301',
          name: 'Descuento alto',
          conditions: { minDiscountPercent: 30 },
          priority: 10,
          validFrom: null,
          validTo: null,
        },
      ],
      version: 1_797_000_000_000,
    });
    expect(parseIntegrationEvent(policies)).toMatchObject({ ok: true });
    const unknownCondition = {
      ...policies,
      payload: {
        ...policies.payload,
        policies: [{ ...policies.payload.policies[0], conditions: { category: 'x' } }],
      },
    };
    expect(parseIntegrationEvent(unknownCondition)).toMatchObject({ ok: false });
  });
});
