import { describe, expect, it } from 'vitest';
import {
  type LoyaltyProgram,
  closeDataRequestFields,
  customersTabs,
  describeCondition,
  describeRules,
  programFields,
  segmentFields,
} from './customers';

const money = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;

describe('reglas de segmentos', () => {
  it('muestra los montos en soles, las listas y los sí/no', () => {
    expect(describeCondition({ field: 'total_spent_cents', op: 'gte', value: 50000 }, money)).toBe(
      'Gasto total ≥ S/ 500.00',
    );
    expect(
      describeCondition(
        { field: 'rfm_segment', op: 'in', value: ['champions', 'loyal'] },
        money,
        new Map([['champions', 'Campeones']]),
      ),
    ).toBe('Segmento RFM es Campeones o loyal');
    expect(describeCondition({ field: 'marketing_email_consent', op: 'eq', value: true }, money)).toBe(
      'Acepta correos de marketing = sí',
    );
  });

  it('une las condiciones según match', () => {
    const conditions = [
      { field: 'orders_count', op: 'gte', value: 2 },
      { field: 'returns_count', op: 'lte', value: 0 },
    ];
    expect(describeRules({ match: 'any', conditions }, money)).toBe('Pedidos pagados ≥ 2 o Devoluciones ≤ 0');
    expect(describeRules(null, money)).toBe('Sin reglas');
  });

  it('un estático no pide reglas al editarlo', () => {
    const fields = segmentFields({
      id: 's1',
      code: 'vip',
      name: 'VIP',
      description: null,
      type: 'static',
      rules: null,
      isActive: true,
      membersCount: 3,
      lastComputedAt: null,
      createdAt: '',
      updatedAt: '',
      version: 1,
    });
    expect(fields.map((field) => field.name)).toEqual(['name', 'description', 'isActive']);
    expect(segmentFields().map((field) => field.name)).toContain('rules');
  });
});

describe('ARCO y puntos', () => {
  it('advierte la anonimización al atender una cancelación', () => {
    expect(closeDataRequestFields('cancellation', 'complete')[0]?.help).toMatch(/anonimiza/);
    expect(closeDataRequestFields('access', 'reject')[0]?.label).toBe('Motivo');
  });

  it('precarga el programa con las opciones de canje como enteros', () => {
    const program = {
      name: 'Puntos',
      isActive: false,
      pointsPerSol: '1',
      centsPerHundredPoints: 100,
      minRedeemPoints: 500,
      maxRedeemPercent: 50,
      expirationMonths: null,
      redemptionPoints: [500, 1000],
      couponValidDays: 90,
      startedAt: null,
    } as unknown as LoyaltyProgram;
    const options = programFields(program).find((field) => field.name === 'redemptionPoints');
    expect(options).toMatchObject({ listOf: 'integer', defaultValue: ['500', '1000'] });
  });

  it('muestra solo las pestañas permitidas', () => {
    expect(customersTabs('loyalty', ['ecommerce:loyalty.manage']).map((tab) => tab.href)).toEqual([
      '/tienda/clientes/puntos',
      '/tienda/clientes/puntos/cuentas',
    ]);
  });
});
