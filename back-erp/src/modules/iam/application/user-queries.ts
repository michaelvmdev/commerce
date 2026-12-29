import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { type StaffUserStatus } from '../domain/staff-user';

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface StaffUserSummaryView {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly status: StaffUserStatus;
  readonly roles: readonly string[];
  readonly totpEnabled: boolean;
  readonly mustChangePassword: boolean;
  /** Bloqueada por intentos fallidos hasta esa fecha (null si no lo está). */
  readonly lockedUntil: Date | null;
  readonly lastLoginAt: Date | null;
  readonly createdAt: Date;
}

export interface StaffUserDetailView extends StaffUserSummaryView {
  /** Permisos efectivos (unión de sus roles). */
  readonly permissions: readonly string[];
  readonly activeSessions: number;
  readonly recentLogins: readonly {
    readonly at: Date;
    readonly succeeded: boolean;
    readonly reason: string | null;
    readonly ip: string | null;
  }[];
}

export interface RoleView {
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly isSystem: boolean;
  readonly permissions: readonly { readonly code: string; readonly description: string | null }[];
  readonly userCount: number;
}

export interface StaffUserFilter {
  readonly q?: string;
  readonly status?: StaffUserStatus;
  readonly role?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** Lectura del personal para la administración (adaptador: Prisma). */
export interface IamReadModel {
  listUsers(filter: StaffUserFilter, now: Date): Promise<Page<StaffUserSummaryView>>;
  getUser(id: string, now: Date): Promise<StaffUserDetailView | null>;
  listRoles(): Promise<RoleView[]>;
}

export const IAM_READ_MODEL = Symbol('IamReadModel');

export class ListStaffUsersQuery {
  constructor(readonly filter: StaffUserFilter) {}
}

@QueryHandler(ListStaffUsersQuery)
export class ListStaffUsersHandler implements IQueryHandler<ListStaffUsersQuery, Page<StaffUserSummaryView>> {
  constructor(
    @Inject(IAM_READ_MODEL) private readonly readModel: IamReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ filter }: ListStaffUsersQuery): Promise<Page<StaffUserSummaryView>> {
    return this.readModel.listUsers(filter, this.clock.now());
  }
}

export class GetStaffUserQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetStaffUserQuery)
export class GetStaffUserHandler implements IQueryHandler<
  GetStaffUserQuery,
  Result<StaffUserDetailView, DomainError>
> {
  constructor(
    @Inject(IAM_READ_MODEL) private readonly readModel: IamReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ id }: GetStaffUserQuery): Promise<Result<StaffUserDetailView, DomainError>> {
    const user = await this.readModel.getUser(id, this.clock.now());
    return user === null ? err(DomainError.notFound('iam.user_not_found', 'El usuario no existe')) : ok(user);
  }
}

export class ListRolesQuery {}

@QueryHandler(ListRolesQuery)
export class ListRolesHandler implements IQueryHandler<ListRolesQuery, RoleView[]> {
  constructor(@Inject(IAM_READ_MODEL) private readonly readModel: IamReadModel) {}

  execute(): Promise<RoleView[]> {
    return this.readModel.listRoles();
  }
}
