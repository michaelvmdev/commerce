import { type QueryBus } from '@nestjs/cqrs';
import { DomainError, err, ok } from '@commerce/kernel';
import { type GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import { SettingsReceivablesPolicy } from './prisma-receivables';

function setting(key: string, values: Pick<Setting, 'decimalValue' | 'jsonValue'>): Setting {
  return { kind: 'business_policy', key, validFrom: '2026-01-01', validTo: null, notes: null, ...values };
}

function policyWith(answers: Record<string, ReturnType<typeof ok> | ReturnType<typeof err>>) {
  const execute = jest.fn((query: GetEffectiveSettingQuery) => Promise.resolve(answers[query.key]));
  return new SettingsReceivablesPolicy({ execute } as unknown as QueryBus);
}

describe('SettingsReceivablesPolicy (plazos del cierre diario)', () => {
  it('lee los días de business_policies, en JSON o decimal', async () => {
    const policy = policyWith({
      psp_settlement_days: ok(setting('psp_settlement_days', { decimalValue: null, jsonValue: '5' })),
      psp_deposit_days: ok(setting('psp_deposit_days', { decimalValue: '2', jsonValue: null })),
    });
    await expect(policy.closingPolicy('2026-12-16')).resolves.toEqual({ settlementDays: 5, depositDays: 2 });
  });

  it('sin parámetro vigente o con un valor inválido usa 7 y 3 días', async () => {
    const policy = policyWith({
      psp_settlement_days: err(DomainError.notFound('settings.not_found', 'Sin valor')),
      psp_deposit_days: ok(setting('psp_deposit_days', { decimalValue: null, jsonValue: '-1' })),
    });
    await expect(policy.closingPolicy('2026-12-16')).resolves.toEqual({ settlementDays: 7, depositDays: 3 });
  });
});
