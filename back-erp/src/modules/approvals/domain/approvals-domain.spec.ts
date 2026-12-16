import { unwrap } from '@commerce/kernel';
import { ApprovalPolicy, type ApprovalPolicyInput } from './approval-policy';
import { type AppliedPolicy, ApprovalRequest, type Decider } from './approval-request';

const NOW = new Date('2026-12-17T15:00:00Z');
const REQUESTER = { userId: 'u-requester', name: 'Mía Marketing' };

const definition = (overrides: Partial<ApprovalPolicyInput> = {}): ApprovalPolicyInput => ({
  name: 'Promoción con descuento alto',
  conditions: { minDiscountPercent: 30 },
  levels: [{ level: 1, roles: ['manager', 'admin'] }],
  requires2fa: false,
  priority: 10,
  isActive: true,
  validFrom: null,
  validTo: null,
  ...overrides,
});

const decider = (userId: string, roles: string[], usedSecondFactor = false): Decider => ({
  userId,
  name: `Usuario ${userId}`,
  roles,
  usedSecondFactor,
});

function open(policy: AppliedPolicy | null) {
  return unwrap(
    ApprovalRequest.open({
      id: 'req-1',
      system: 'ecommerce',
      documentType: 'ecommerce_promotion',
      documentId: 'promo-1',
      documentVersion: 2,
      title: '  Promoción CYBER  ',
      summary: [{ label: 'Descuento', value: '50 %' }],
      amountCents: null,
      currency: 'PEN',
      discountPercent: 33.3333,
      requestedBy: REQUESTER,
      policy,
      now: NOW,
    }),
  );
}

const twoLevels: AppliedPolicy = {
  id: 'pol-1',
  name: 'Dos niveles',
  levels: [
    { level: 1, roles: ['manager'] },
    { level: 2, roles: ['admin'] },
  ],
  requires2fa: false,
};

describe('ApprovalPolicy', () => {
  it('crea una política válida y normaliza nombre y roles', () => {
    const policy = unwrap(
      ApprovalPolicy.create({
        id: 'p1',
        documentType: 'ecommerce_promotion',
        definition: definition({ name: '  Alto  ', levels: [{ level: 1, roles: ['manager', 'manager'] }] }),
      }),
    );
    expect(policy.name).toBe('Alto');
    expect(policy.levels).toEqual([{ level: 1, roles: ['manager'] }]);
    expect(policy.version).toBe(0);
    expect(policy.documentType).toBe('ecommerce_promotion');
  });

  it.each([
    ['tipo de documento', { documentType: 'Promo!' }, 'approvals.invalid_document_type'],
    ['nombre vacío', { name: ' ' }, 'approvals.invalid_policy_name'],
    ['montos negativos', { conditions: { minAmountCents: -1 } }, 'approvals.invalid_conditions'],
    [
      'mínimo mayor al máximo',
      { conditions: { minAmountCents: 10, maxAmountCents: 5 } },
      'approvals.invalid_conditions',
    ],
    ['descuento fuera de rango', { conditions: { minDiscountPercent: 101 } }, 'approvals.invalid_conditions'],
    ['sin niveles', { levels: [] }, 'approvals.invalid_levels'],
    ['niveles desordenados', { levels: [{ level: 2, roles: ['admin'] }] }, 'approvals.invalid_levels'],
    ['nivel sin roles', { levels: [{ level: 1, roles: [] }] }, 'approvals.invalid_levels'],
    ['rol inválido', { levels: [{ level: 1, roles: ['Gerente'] }] }, 'approvals.invalid_levels'],
    ['prioridad', { priority: 1.5 }, 'approvals.invalid_priority'],
    ['fecha inválida', { validFrom: '2026-02-30' }, 'approvals.invalid_validity'],
    ['vigencia invertida', { validFrom: '2026-12-31', validTo: '2026-12-01' }, 'approvals.invalid_validity'],
  ])('rechaza %s', (_label, overrides, code) => {
    const { documentType = 'purchase_order', ...rest } = overrides as Partial<ApprovalPolicyInput> & {
      documentType?: string;
    };
    const result = ApprovalPolicy.create({ id: 'p1', documentType, definition: definition(rest) });
    expect(result.ok ? null : result.error.code).toBe(code);
  });

  it('al editar informa si hubo cambios y valida igual que al crear', () => {
    const policy = unwrap(
      ApprovalPolicy.create({ id: 'p1', documentType: 'x_doc', definition: definition() }),
    );
    expect(unwrap(policy.update(definition()))).toBe(false);
    expect(unwrap(policy.update(definition({ priority: 20, requires2fa: true })))).toBe(true);
    expect(policy.priority).toBe(20);
    expect(policy.requires2fa).toBe(true);
    expect(policy.update(definition({ levels: [] })).ok).toBe(false);
    expect(policy.snapshot()).toMatchObject({ isActive: true, validFrom: null, validTo: null });
    expect(policy.conditions).toEqual({ minDiscountPercent: 30 });
    expect(policy.isActive).toBe(true);
    expect(policy.validFrom).toBeNull();
    expect(policy.validTo).toBeNull();
    expect(ApprovalPolicy.restore(policy.snapshot()).name).toBe(policy.name);
  });
});

describe('ApprovalRequest', () => {
  it('sin política se aprueba sola al abrirse', () => {
    const request = open(null);
    expect(request.status).toBe('approved');
    expect(request.automatic).toBe(true);
    expect(request.pendingLevel()).toBeNull();
    expect(request.snapshot()).toMatchObject({
      title: 'Promoción CYBER',
      discountPercent: 33.33,
      decidedAt: NOW,
    });
    expect(request.pullDomainEvents()).toEqual([
      expect.objectContaining({ outcome: 'approved', automatic: true, decidedBy: null }),
    ]);
  });

  it('valida título, resumen, monto y descuento', () => {
    const base = {
      id: 'r',
      system: 'erp' as const,
      documentType: 'purchase_order',
      documentId: 'oc-1',
      documentVersion: null,
      title: 'OC',
      summary: [] as { label: string; value: string }[],
      amountCents: 1,
      currency: 'PEN' as const,
      discountPercent: null,
      requestedBy: REQUESTER,
      policy: twoLevels,
      now: NOW,
    };
    const code = (overrides: Partial<typeof base>) => {
      const result = ApprovalRequest.open({ ...base, ...overrides });
      return result.ok ? null : result.error.code;
    };
    expect(code({})).toBeNull();
    expect(code({ title: ' ' })).toBe('approvals.invalid_title');
    expect(code({ summary: Array.from({ length: 41 }, () => ({ label: 'a', value: 'b' })) })).toBe(
      'approvals.invalid_summary',
    );
    expect(code({ amountCents: -5 })).toBe('approvals.invalid_amount');
    expect(code({ discountPercent: 120 } as never)).toBe('approvals.invalid_discount');
  });

  it('recorre los niveles en orden y se aprueba con el último', () => {
    const request = open(twoLevels);
    expect(request.status).toBe('pending');
    expect(request.pendingLevel()).toEqual({ level: 1, roles: ['manager'] });
    expect(request.canBeDecidedBy({ userId: 'boss', roles: ['admin'] })).toBe(false);
    expect(request.canBeDecidedBy({ userId: 'mgr', roles: ['manager'] })).toBe(true);

    unwrap(
      request.decide({ decider: decider('mgr', ['manager']), decision: 'approved', comment: ' ', now: NOW }),
    );
    expect(request.status).toBe('pending');
    expect(request.pendingLevel()).toEqual({ level: 2, roles: ['admin'] });
    expect(request.pullDomainEvents()).toEqual([]);

    unwrap(
      request.decide({ decider: decider('boss', ['admin']), decision: 'approved', comment: 'Ok', now: NOW }),
    );
    expect(request.status).toBe('approved');
    expect(request.automatic).toBe(false);
    expect(request.snapshot().decisions.map((d) => [d.level, d.decidedBy.userId, d.comment])).toEqual([
      [1, 'mgr', null],
      [2, 'boss', 'Ok'],
    ]);
    expect(request.pullDomainEvents()).toEqual([
      expect.objectContaining({
        outcome: 'approved',
        automatic: false,
        decidedBy: { userId: 'boss', name: 'Usuario boss' },
      }),
    ]);
  });

  it('nadie decide lo que pidió ni dos niveles de la misma solicitud', () => {
    const request = open(twoLevels);
    const own = request.decide({
      decider: decider(REQUESTER.userId, ['manager', 'admin']),
      decision: 'approved',
      comment: null,
      now: NOW,
    });
    expect(own.ok ? null : own.error.code).toBe('approvals.own_request');

    unwrap(
      request.decide({
        decider: decider('both', ['manager', 'admin']),
        decision: 'approved',
        comment: null,
        now: NOW,
      }),
    );
    const twice = request.decide({
      decider: decider('both', ['manager', 'admin']),
      decision: 'approved',
      comment: null,
      now: NOW,
    });
    expect(twice.ok ? null : twice.error.code).toBe('approvals.already_decided');

    const wrongRole = request.decide({
      decider: decider('mgr2', ['manager']),
      decision: 'approved',
      comment: null,
      now: NOW,
    });
    expect(wrongRole.ok ? null : wrongRole.error.code).toBe('approvals.not_an_approver');
  });

  it('rechazar exige motivo y cierra la solicitud en cualquier nivel', () => {
    const request = open(twoLevels);
    const noReason = request.decide({
      decider: decider('mgr', ['manager']),
      decision: 'rejected',
      comment: null,
      now: NOW,
    });
    expect(noReason.ok ? null : noReason.error.code).toBe('approvals.comment_required');
    const tooLong = request.decide({
      decider: decider('mgr', ['manager']),
      decision: 'rejected',
      comment: 'x'.repeat(1_001),
      now: NOW,
    });
    expect(tooLong.ok ? null : tooLong.error.code).toBe('approvals.invalid_comment');

    unwrap(
      request.decide({
        decider: decider('mgr', ['manager']),
        decision: 'rejected',
        comment: 'Muy alto',
        now: NOW,
      }),
    );
    expect(request.status).toBe('rejected');
    expect(request.pullDomainEvents()).toEqual([
      expect.objectContaining({ outcome: 'rejected', comment: 'Muy alto' }),
    ]);
    const after = request.decide({
      decider: decider('boss', ['admin']),
      decision: 'approved',
      comment: null,
      now: NOW,
    });
    expect(after.ok ? null : after.error.code).toBe('approvals.not_pending');
  });

  it('exige 2FA cuando la política lo pide', () => {
    const request = open({ ...twoLevels, requires2fa: true, levels: [{ level: 1, roles: ['manager'] }] });
    const without = request.decide({
      decider: decider('mgr', ['manager']),
      decision: 'approved',
      comment: null,
      now: NOW,
    });
    expect(without.ok ? null : without.error.code).toBe('approvals.second_factor_required');
    unwrap(
      request.decide({
        decider: decider('mgr', ['manager'], true),
        decision: 'approved',
        comment: null,
        now: NOW,
      }),
    );
    expect(request.status).toBe('approved');
  });

  it('se cancela solo si está pendiente, con motivo opcional', () => {
    const request = open(twoLevels);
    const tooLong = request.cancel({ by: REQUESTER, reason: 'x'.repeat(1_001), now: NOW });
    expect(tooLong.ok ? null : tooLong.error.code).toBe('approvals.invalid_comment');
    unwrap(request.cancel({ by: REQUESTER, reason: '  Cambié la promoción ', now: NOW }));
    expect(request.snapshot()).toMatchObject({ status: 'cancelled', cancelReason: 'Cambié la promoción' });
    expect(request.pullDomainEvents()).toEqual([
      expect.objectContaining({ outcome: 'cancelled', decidedBy: REQUESTER }),
    ]);
    const again = request.cancel({ by: REQUESTER, reason: null, now: NOW });
    expect(again.ok ? null : again.error.code).toBe('approvals.not_pending');
    expect(ApprovalRequest.restore(request.snapshot()).status).toBe('cancelled');
    expect(request.system).toBe('ecommerce');
    expect(request.requestedBy).toEqual(REQUESTER);
    expect(request.version).toBe(0);
  });
});
