import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type DomainError, type Result } from '@commerce/kernel';
import {
  COMPANY_REPOSITORY,
  type CompanyProfile,
  type CompanyRepository,
  validateCompany,
} from '../domain/company';

export class GetCompanyQuery {}

@QueryHandler(GetCompanyQuery)
export class GetCompanyHandler implements IQueryHandler<GetCompanyQuery, CompanyProfile | null> {
  constructor(@Inject(COMPANY_REPOSITORY) private readonly companies: CompanyRepository) {}

  execute(): Promise<CompanyProfile | null> {
    return this.companies.get();
  }
}

export class UpdateCompanyCommand {
  constructor(readonly profile: CompanyProfile) {}
}

/** Registra o corrige los datos del emisor (solo `erp:settings.manage`). */
@CommandHandler(UpdateCompanyCommand)
export class UpdateCompanyHandler implements ICommandHandler<
  UpdateCompanyCommand,
  Result<CompanyProfile, DomainError>
> {
  constructor(@Inject(COMPANY_REPOSITORY) private readonly companies: CompanyRepository) {}

  async execute({ profile }: UpdateCompanyCommand): Promise<Result<CompanyProfile, DomainError>> {
    const valid = validateCompany(profile);
    if (valid.ok) await this.companies.save(valid.value);
    return valid;
  }
}
