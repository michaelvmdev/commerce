import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, type DomainError, type IdGenerator, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  COMPANY_REPOSITORY,
  type CompanyProfile,
  type CompanyRepository,
  validateCompany,
} from '../domain/company';
import { companyProfileChangedMessage } from './ecommerce-sync';

export class GetCompanyQuery {}

@QueryHandler(GetCompanyQuery)
export class GetCompanyHandler implements IQueryHandler<GetCompanyQuery, CompanyProfile | null> {
  constructor(@Inject(COMPANY_REPOSITORY) private readonly companies: CompanyRepository) {}

  execute(): Promise<CompanyProfile | null> {
    return this.companies.get();
  }
}

export class UpdateCompanyCommand {
  constructor(
    readonly profile: CompanyProfile,
    readonly actorId: string,
  ) {}
}

/**
 * Registra o corrige los datos del emisor (solo `erp:settings.manage`). Queda auditado y la tienda
 * recibe su identidad legal con `CompanyProfileChanged` (doc 17 §3.6).
 */
@CommandHandler(UpdateCompanyCommand)
export class UpdateCompanyHandler implements ICommandHandler<
  UpdateCompanyCommand,
  Result<CompanyProfile, DomainError>
> {
  constructor(
    @Inject(COMPANY_REPOSITORY) private readonly companies: CompanyRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ profile, actorId }: UpdateCompanyCommand): Promise<Result<CompanyProfile, DomainError>> {
    const valid = validateCompany(profile);
    if (!valid.ok) return valid;
    const at = this.clock.now();
    await this.companies.save(valid.value, { actorId, at }, [
      companyProfileChangedMessage(valid.value, this.ids, at),
    ]);
    return valid;
  }
}
