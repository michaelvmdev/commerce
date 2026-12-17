import { type CompanyProfile, type CompanyRepository } from '../domain/company';
import { GetCompanyHandler, UpdateCompanyCommand, UpdateCompanyHandler } from './company';

class FakeCompanies implements CompanyRepository {
  profile: CompanyProfile | null = null;
  async get(): Promise<CompanyProfile | null> {
    return this.profile;
  }
  async save(profile: CompanyProfile): Promise<void> {
    this.profile = profile;
  }
}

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
    const update = new UpdateCompanyHandler(companies);
    expect(await new GetCompanyHandler(companies).execute()).toBeNull();
    expect(await update.execute(new UpdateCompanyCommand(input))).toMatchObject({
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
  });

  it('rechaza RUC inválidos o que no son de empresa/persona con negocio y datos vacíos', async () => {
    const companies = new FakeCompanies();
    const update = new UpdateCompanyHandler(companies);
    for (const [change, code] of [
      [{ ruc: '20100070971' }, 'ruc.invalid_check_digit'],
      [{ ruc: '15000000008' }, 'company.invalid_ruc'],
      [{ legalName: ' ' }, 'company.invalid'],
      [{ fiscalAddress: 'Av' }, 'company.invalid'],
    ] as const) {
      const result = await update.execute(new UpdateCompanyCommand({ ...input, ...change }));
      expect(result).toMatchObject({ ok: false, error: { code } });
    }
    expect(companies.profile).toBeNull();
  });
});
