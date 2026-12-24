import {
  frequencyMonetaryOf,
  quintileScore,
  quintileScores,
  RFM_SEGMENT_CODES,
  RFM_SEGMENTS,
  rfmSegmentName,
  rfmSegmentOf,
} from './rfm';
import { parseSegmentRules, sameRules, Segment, SEGMENT_FIELD_NAMES } from './segment';

describe('RFM', () => {
  it('el puntaje va de 1 a 5 por posición y los empates comparten puntaje', () => {
    expect(quintileScores([10, 20, 30, 40, 50])).toEqual([1, 2, 3, 4, 5]);
    expect(quintileScores([5, 5, 5, 5])).toEqual([1, 1, 1, 1]);
    // 8 de 10 compraron una vez: todos 1; los dos que compraron más, 5.
    expect(quintileScores([1, 1, 1, 1, 1, 1, 1, 1, 3, 2])).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 5, 5]);
    expect(quintileScores([7])).toEqual([1]);
    expect(quintileScore(1, 0)).toBe(1);
    expect(quintileScore(0, 10)).toBe(1);
    expect(quintileScore(10, 10)).toBe(5);
  });

  it('fm es el promedio redondeado hacia arriba en el medio', () => {
    expect(frequencyMonetaryOf(3, 4)).toBe(4);
    expect(frequencyMonetaryOf(1, 1)).toBe(1);
    expect(frequencyMonetaryOf(5, 4)).toBe(5);
    expect(frequencyMonetaryOf(1, 2)).toBe(2);
  });

  it('la tabla cubre las 25 combinaciones de recencia × fm', () => {
    for (let r = 1; r <= 5; r += 1) {
      for (let fm = 1; fm <= 5; fm += 1) {
        const covering = RFM_SEGMENTS.filter(
          (s) =>
            r >= s.recency[0] &&
            r <= s.recency[1] &&
            fm >= s.frequencyMonetary[0] &&
            fm <= s.frequencyMonetary[1],
        );
        expect(covering.length).toBeGreaterThan(0);
      }
    }
  });

  it.each([
    [5, 5, 5, 'champions'],
    [4, 4, 5, 'champions'],
    [3, 5, 5, 'loyal'],
    [5, 3, 3, 'loyal'],
    [5, 2, 2, 'potential_loyalists'],
    [5, 1, 1, 'new_customers'],
    [4, 1, 1, 'promising'],
    [3, 1, 2, 'need_attention'],
    [1, 5, 5, 'cant_lose'],
    [2, 3, 4, 'at_risk'],
    [2, 1, 1, 'hibernating'],
    [1, 1, 2, 'lost'],
    [9, 9, 9, 'lost'],
  ])('r=%i f=%i m=%i → %s', (r, f, m, code) => {
    expect(rfmSegmentOf(r, f, m)).toBe(code);
  });

  it('nombra los segmentos', () => {
    expect(RFM_SEGMENT_CODES).toHaveLength(10);
    expect(rfmSegmentName('at_risk')).toBe('En riesgo');
    expect(rfmSegmentName('otro')).toBeNull();
  });
});

describe('reglas de un segmento dinámico', () => {
  it('valida y normaliza', () => {
    const parsed = parseSegmentRules({
      match: 'all',
      conditions: [
        { field: 'total_spent_cents', op: 'gte', value: 100000 },
        { field: 'rfm_segment', op: 'in', value: ['loyal', 'champions', 'loyal'] },
        { field: 'marketing_email_consent', op: 'eq', value: true },
        { field: 'days_since_last_order', op: 'lte', value: 90 },
      ],
    });
    expect(parsed.ok && parsed.value).toEqual({
      match: 'all',
      conditions: [
        { field: 'total_spent_cents', op: 'gte', value: 100000 },
        { field: 'rfm_segment', op: 'in', value: ['champions', 'loyal'] },
        { field: 'marketing_email_consent', op: 'eq', value: true },
        { field: 'days_since_last_order', op: 'lte', value: 90 },
      ],
    });
    expect(SEGMENT_FIELD_NAMES).toContain('loyalty_points');
  });

  it('rechaza reglas mal formadas con el detalle de cada problema', () => {
    const parsed = parseSegmentRules({
      match: 'some',
      conditions: [
        { field: 'favorite_color', op: 'eq', value: 'rojo' },
        { field: 'orders_count', op: 'in', value: 3 },
        { field: 'orders_count', op: 'gte', value: 2.5 },
        { field: 'nps_last_score', op: 'lte', value: 11 },
        { field: 'customer_type', op: 'gte', value: ['person'] },
        { field: 'customer_type', op: 'in', value: ['robot'] },
        { field: 'rfm_segment', op: 'not_in', value: [] },
        { field: 'marketing_email_consent', op: 'eq', value: 'sí' },
        { field: 'marketing_email_consent', op: 'in', value: true },
      ],
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.code).toBe('segments.invalid_rules');
    const fields = (parsed.error.details as { problems: { field: string }[] }).problems.map((p) => p.field);
    expect(fields).toEqual([
      'match',
      'conditions[0].field',
      'conditions[1].op',
      'conditions[2].value',
      'conditions[3].value',
      'conditions[4].op',
      'conditions[5].value',
      'conditions[6].value',
      'conditions[7].value',
      'conditions[8].value',
    ]);
  });

  it('exige de 1 a 10 condiciones y reglas presentes', () => {
    expect(parseSegmentRules({ match: 'any', conditions: [] }).ok).toBe(false);
    const eleven = Array.from({ length: 11 }, () => ({ field: 'orders_count', op: 'gte', value: 1 }));
    expect(parseSegmentRules({ match: 'any', conditions: eleven }).ok).toBe(false);
    const none = parseSegmentRules(null);
    expect(!none.ok && none.error.code).toBe('segments.invalid_rules');
    expect(parseSegmentRules({ match: 'all', conditions: 'x' as never }).ok).toBe(false);
  });

  it('compara reglas por contenido', () => {
    const a = {
      match: 'all' as const,
      conditions: [{ field: 'orders_count' as const, op: 'gte' as const, value: 1 }],
    };
    expect(sameRules(a, { ...a })).toBe(true);
    expect(sameRules(a, null)).toBe(false);
    expect(sameRules(null, null)).toBe(true);
  });
});

describe('Segment', () => {
  const rules = { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 3 }] };

  it('crea un dinámico activo con el código en minúsculas', () => {
    const created = Segment.create('s1', ' VIP_2027 ', 'dynamic', {
      name: '  Clientes   VIP ',
      description: '  Gastan mucho  ',
      rules,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.snapshot).toEqual({
      id: 's1',
      code: 'vip_2027',
      type: 'dynamic',
      name: 'Clientes VIP',
      description: 'Gastan mucho',
      rules: { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 3 }] },
      isActive: true,
      version: 0,
    });
    expect(created.value.code).toBe('vip_2027');
    expect(created.value.type).toBe('dynamic');
    expect(created.value.isActive).toBe(true);
    expect(created.value.rules).not.toBeNull();
  });

  it('un estático no lleva reglas y uno dinámico sí', () => {
    const staticOk = Segment.create('s2', 'evento_lima', 'static', { name: 'Feria de Lima', rules: null });
    expect(staticOk.ok && staticOk.value.rules).toBeNull();
    const staticWithRules = Segment.create('s3', 'evento_lima', 'static', { name: 'Feria de Lima', rules });
    expect(!staticWithRules.ok && staticWithRules.error.code).toBe('segments.invalid_segment');
    const dynamicWithout = Segment.create('s4', 'vip', 'dynamic', { name: 'VIP' });
    expect(!dynamicWithout.ok && dynamicWithout.error.code).toBe('segments.invalid_rules');
  });

  it('valida el código, el tipo, el nombre y la descripción', () => {
    expect(Segment.create('s', 'a', 'static', { name: 'Nombre' }).ok).toBe(false);
    const code = Segment.create('s', 'con espacio', 'static', { name: 'Nombre' });
    expect(!code.ok && code.error.code).toBe('segments.invalid_code');
    const type = Segment.create('s', 'valido', 'mixto' as never, { name: 'Nombre' });
    expect(!type.ok && type.error.code).toBe('segments.invalid_segment');
    const name = Segment.create('s', 'valido', 'static', { name: 'x', description: 'y'.repeat(501) });
    expect(!name.ok && (name.error.details as { problems: unknown[] }).problems).toHaveLength(2);
  });

  it('al editar sube la versión y dice si hay que recalcular', () => {
    const segment = Segment.create('s1', 'vip', 'dynamic', { name: 'VIP', rules });
    if (!segment.ok) throw new Error('segment');
    const s = segment.value;

    const same = s.update({ name: 'VIP', rules }, true);
    expect(same.ok && same.value).toEqual({ changed: false, recompute: false });
    expect(s.version).toBe(0);

    const renamed = s.update({ name: 'VIP 2027', rules }, true);
    expect(renamed.ok && renamed.value).toEqual({ changed: true, recompute: false });
    expect(s.version).toBe(1);

    const newRules = { match: 'any', conditions: [{ field: 'orders_count', op: 'gte', value: 5 }] };
    const ruled = s.update({ name: 'VIP 2027', rules: newRules }, true);
    expect(ruled.ok && ruled.value).toEqual({ changed: true, recompute: true });

    const off = s.update({ name: 'VIP 2027', rules: newRules }, false);
    expect(off.ok && off.value).toEqual({ changed: true, recompute: false });
    expect(s.isActive).toBe(false);

    const on = s.update({ name: 'VIP 2027', rules: newRules }, true);
    expect(on.ok && on.value).toEqual({ changed: true, recompute: true });
    expect(s.version).toBe(4);

    const invalid = s.update({ name: 'VIP 2027', rules: { match: 'all', conditions: [] } }, true);
    expect(invalid.ok).toBe(false);
    expect(s.version).toBe(4);
  });

  it('un estático nunca recalcula al editarse', () => {
    const segment = Segment.restore({
      id: 's2',
      code: 'evento',
      type: 'static',
      name: 'Evento',
      description: null,
      rules: null,
      isActive: false,
      version: 2,
    });
    const reactivated = segment.update({ name: 'Evento' }, true);
    expect(reactivated.ok && reactivated.value).toEqual({ changed: true, recompute: false });
    expect(segment.version).toBe(3);
  });
});
