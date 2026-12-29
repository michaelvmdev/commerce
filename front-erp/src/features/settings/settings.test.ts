import { describe, expect, it } from 'vitest';
import {
  type ApprovalPolicy,
  type Role,
  assignRolesFields,
  companyFields,
  newUserFields,
  policyFields,
  settingHref,
  settingName,
  settingValue,
  settingVersionFields,
  versionState,
} from './settings';

const setting = (value: unknown, validFrom = '2026-01-01', validTo: string | null = null) => ({
  kind: 'business_policy' as const,
  key: 'return_window_days',
  value,
  validFrom,
  validTo,
  notes: null,
});

describe('parámetros con vigencia', () => {
  it('nombra las claves conocidas y deja las demás tal cual', () => {
    expect(settingName('igv_rate')).toBe('Tasa del IGV');
    expect(settingName('nueva_clave')).toBe('nueva_clave');
    expect(settingHref({ kind: 'tax_parameter', key: 'igv_rate' })).toBe(
      '/configuracion/parametros/tax_parameter/igv_rate',
    );
  });

  it('muestra números y textos tal cual y los objetos en JSON', () => {
    expect(settingValue('0.18')).toBe('0.18');
    expect(settingValue(30)).toBe('30');
    expect(settingValue({ amountCents: 500000 })).toBe('{"amountCents":500000}');
    expect(settingValue(null)).toBe('—');
  });

  it('clasifica la versión respecto de hoy con fechas inclusivas', () => {
    expect(versionState(setting(1, '2026-01-01', '2026-12-27'), '2026-12-28')).toBe('past');
    expect(versionState(setting(1, '2026-01-01', '2026-12-28'), '2026-12-28')).toBe('current');
    expect(versionState(setting(1, '2026-12-29'), '2026-12-28')).toBe('future');
  });

  it('pide un número para un valor simple y JSON para uno estructurado', () => {
    const simple = settingVersionFields('2026-12-28', setting('30'));
    expect(simple[0]).toMatchObject({ kind: 'number', defaultValue: 30 });
    expect(simple[1]).toMatchObject({ name: 'validFrom', defaultValue: '2026-12-28' });
    expect(settingVersionFields('2026-12-28', setting({ mon: ['09:00', '18:00'] }))[0]).toMatchObject({
      kind: 'json',
    });
    expect(settingVersionFields('2026-12-28', null)[0]).toMatchObject({
      kind: 'number',
      defaultValue: undefined,
    });
  });

  it('precarga los datos de la empresa y anula los opcionales vacíos', () => {
    const fields = companyFields({
      ruc: '20100070970',
      legalName: 'Comercio SAC',
      tradeName: null,
      fiscalAddress: 'Av. Lima 1',
      email: null,
      phone: null,
      website: null,
    });
    expect(fields.find((field) => field.name === 'ruc')?.defaultValue).toBe('20100070970');
    expect(fields.find((field) => field.name === 'tradeName')).toMatchObject({ emptyAs: 'null' });
    expect(
      companyFields(null).every((field) => field.defaultValue === undefined || field.defaultValue === null),
    ).toBe(true);
  });
});

const roles: Role[] = [
  { code: 'admin', name: 'Administrador', description: null, isSystem: true, permissions: [], userCount: 1 },
  { code: 'manager', name: 'Gerente', description: null, isSystem: true, permissions: [], userCount: 0 },
];

describe('políticas de aprobación', () => {
  const policy: ApprovalPolicy = {
    id: 'p1',
    documentType: 'purchase_order',
    name: 'OC grande',
    conditions: { minAmountCents: 500000 },
    levels: [{ level: 1, roles: ['admin'] }],
    requires2fa: true,
    priority: 20,
    isActive: true,
    validFrom: null,
    validTo: null,
    version: 3,
  };
  const types = [{ value: 'purchase_order', label: 'Orden de compra' }];
  const options = roles.map((role) => ({ value: role.code, label: role.name }));

  it('elige el documento solo al crear y arranca con un nivel vacío', () => {
    const fields = policyFields(types, options);
    expect(fields[0]).toMatchObject({ name: 'documentType', kind: 'select', required: true });
    expect(fields.find((field) => field.name === 'levels')?.defaultValue).toEqual([{ level: 1, roles: [] }]);
    expect(fields.find((field) => field.name === 'levels')?.help).toContain('admin, manager');
  });

  it('precarga la política al editar sin dejar cambiar el documento', () => {
    const fields = policyFields(types, options, policy);
    expect(fields.some((field) => field.name === 'documentType')).toBe(false);
    expect(fields.find((field) => field.name === 'conditions.minAmountCents')?.defaultValue).toBe(500000);
    expect(fields.find((field) => field.name === 'levels')?.defaultValue).toEqual([
      { level: 1, roles: ['admin'] },
    ]);
    expect(fields.find((field) => field.name === 'requires2fa')?.defaultValue).toBe(true);
  });
});

describe('usuarios', () => {
  it('ofrece los roles por su nombre y marca los actuales', () => {
    expect(newUserFields(roles)[2]).toMatchObject({
      kind: 'multiselect',
      options: [
        { value: 'admin', label: 'Administrador' },
        { value: 'manager', label: 'Gerente' },
      ],
    });
    expect(assignRolesFields(roles, ['manager'])[0]?.defaultValue).toEqual(['manager']);
  });
});
