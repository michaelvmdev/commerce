import { FixedClock } from '@commerce/kernel';
import { type CompanyProfile, type CompanyRepository } from '../domain/company';
import { type OutboxMessage, type SettingsAudit } from '../domain/settings.repository';
import { GetCompanyHandler, UpdateCompanyCommand, UpdateCompanyHandler } from './company';

class FakeCompanies implements CompanyRepository {
  profile: CompanyProfile | null = null;
  audits: SettingsAudit[] = [];
  outbox: OutboxMessage[] = [];
  async get(): Promise<CompanyProfile | null> {
    return this.profile;
  }
  async save(profile: CompanyProfile, audit: SettingsAudit, outbox: readonly OutboxMessage[]): Promise<void> {
    this.profile = profile;
    this.audits.push(audit);
    this.outbox.push(...outbox);
  }
}

const NOW = new Date('2026-12-17T15:00:00Z');
const handler = (companies: FakeCompanies) =>
  new UpdateCompanyHandler(companies, new FixedClock(NOW), { next: () => 'evt-1' });

const input: CompanyProfile = {
  ruc: ' 20100070970 ',
  legalName: ' Comercio Perú S.A.C. ',
  tradeName: ' ',
  fiscalAddress: ' Av. Larco 123, Miraflores ',
  email: 'ventas@example.com',
  phone: null,
  website: null,
};

describe('settings: datos de la empresa', () => {
  it('valida y guarda el emisor limpio; se lee después', async () => {
    const companies = new FakeCompanies();
    const update = handler(companies);
    expect(await new GetCompanyHandler(companies).execute()).toBeNull();
    expect(await update.execute(new UpdateCompanyCommand(input, 'user-1'))).toMatchObject({
      ok: true,
      value: {
        ruc: '20100070970',
        legalName: 'Comercio Perú S.A.C.',
        tradeName: null,
        fiscalAddress: 'Av. Larco 123, Miraflores',
        email: 'ventas@example.com',
      },
    });
    expect(await new GetCompanyHandler(companies).execute()).toMatchObject({ ruc: '20100070970' });
    expect(companies.audits).toEqual([{ actorId: 'user-1', at: NOW }]);
    // La tienda recibe su identidad legal, con la versión del cambio.
    expect(companies.outbox).toEqual([
      {
        eventId: 'evt-1',
        eventType: 'CompanyProfileChanged',
        eventVersion: 1,
        aggregateType: 'company',
        aggregateId: '20100070970',
        payload: expect.objectContaining({
          ruc: '20100070970',
          legalName: 'Comercio Perú S.A.C.',
          version: NOW.getTime(),
        }),
        occurredAt: NOW,
      },
    ]);
  });

  it('rechaza RUC inválidos o que no son de empresa/persona con negocio y datos vacíos', async () => {
    const companies = new FakeCompanies();
    const update = handler(companies);
    for (const [change, code] of [
      [{ ruc: '20100070971' }, 'ruc.invalid_check_digit'],
      [{ ruc: '15000000008' }, 'company.invalid_ruc'],
      [{ legalName: ' ' }, 'company.invalid'],
      [{ fiscalAddress: 'Av' }, 'company.invalid'],
    ] as const) {
      const result = await update.execute(new UpdateCompanyCommand({ ...input, ...change }, 'user-1'));
      expect(result).toMatchObject({ ok: false, error: { code } });
    }
    expect(companies.profile).toBeNull();
    expect(companies.outbox).toEqual([]);
  });
});
