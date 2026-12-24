import {
  type AccountBalance,
  buildStatement,
  isStatementKind,
  type StatementLineInput,
  validateStatementDefinition,
} from './financial-statements';
import { isPleBook, pleCorrelative, pleFileName, pleJournal, pleLedger, type PleRow } from './ple';

const line = (code: string, over: Partial<StatementLineInput> = {}): StatementLineInput => ({
  code,
  name: `Rubro ${code}`,
  parentCode: null,
  sortOrder: 10,
  sign: 1,
  isHidden: false,
  accounts: [],
  ...over,
});
const known = new Set(['10', '1041', '12', '40', '42', '50', '59', '60', '70', '79', '94']);
const issues = (result: ReturnType<typeof validateStatementDefinition>) =>
  result.ok ? [] : (result.error.details as { issues: { field: string; message: string }[] }).issues;

describe('validateStatementDefinition', () => {
  it('acepta una definición válida y recorta los textos', () => {
    const result = validateStatementDefinition(
      'balance_sheet',
      [
        line(' ACT ', { name: ' Activo ' }),
        line('ACT_EFE', { parentCode: 'ACT', accounts: [{ accountCode: '10', sign: 1 }] }),
        line('NADA', { parentCode: ' ' }),
      ],
      known,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value[0]).toMatchObject({ code: 'ACT', name: 'Activo' });
      expect(result.value[2]!.parentCode).toBeNull();
    }
  });

  it('rechaza un estado desconocido', () => {
    const result = validateStatementDefinition('cash_flow', [line('A')], known);
    expect(result.ok).toBe(false);
    expect(issues(result)[0]!.field).toBe('statement');
    expect(isStatementKind('income_nature')).toBe(true);
  });

  it('informa todos los problemas de la definición', () => {
    const result = validateStatementDefinition(
      'balance_sheet',
      [
        line('bad code'),
        line('DUP'),
        line('DUP', { name: '', sign: 2 as 1, sortOrder: -1 }),
        line('ORPHAN', { parentCode: 'NOPE', isHidden: true }),
        line('LOOP_A', { parentCode: 'LOOP_B' }),
        line('LOOP_B', { parentCode: 'LOOP_A' }),
        line('PARENT', { accounts: [{ accountCode: '10', sign: 1 }], isHidden: true }),
        line('CHILD', {
          parentCode: 'PARENT',
          accounts: [
            { accountCode: '10', sign: 1 },
            { accountCode: '99', sign: 1 },
            { accountCode: '12', sign: 3 as 1 },
          ],
        }),
        line('MANY', {
          accounts: Array.from({ length: 101 }, () => ({ accountCode: '40', sign: 1 as const })),
        }),
      ],
      known,
    );
    const messages = issues(result).map((i) => i.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'Código en mayúsculas, dígitos o «_» (hasta 20)',
        'Código repetido',
        'Nombre de 1 a 160 caracteres',
        'El signo es 1 o -1',
        'Orden entero de 0 a 9 999',
        'No existe el rubro NOPE',
        'Un rubro oculto va en la raíz',
        'Los rubros forman un ciclo',
        'Un rubro con rubros hijos no lleva cuentas',
        'Un rubro oculto no tiene hijos',
        'La cuenta 10 ya está en otro rubro',
        'No existe la cuenta 99',
        'Hasta 100 cuentas por rubro',
      ]),
    );
  });

  it('exige al menos un rubro', () => {
    expect(issues(validateStatementDefinition('income_nature', [], known))[0]!.field).toBe('lines');
  });
});

describe('buildStatement', () => {
  const balances: AccountBalance[] = [
    { code: '1041', name: 'Banco', element: 1, balanceCents: 100_000 },
    { code: '1212', name: 'Facturas', element: 1, balanceCents: 18_000 },
    { code: '4011', name: 'IGV', element: 4, balanceCents: -18_000 },
    { code: '5011', name: 'Capital', element: 5, balanceCents: -50_000 },
    { code: '7011', name: 'Ventas', element: 7, balanceCents: -100_000 },
    { code: '6011', name: 'Compras', element: 6, balanceCents: 50_000 },
    { code: '7911', name: 'Cargas imputables', element: 7, balanceCents: -3_000 },
    { code: '9411', name: 'Administración', element: 9, balanceCents: 3_000 },
    { code: '3311', name: 'Sin rubro', element: 3, balanceCents: 0 },
    { code: '8911', name: 'Sin mapeo', element: 8, balanceCents: 0 },
  ];

  it('arma la situación financiera por el mapeo más específico y cuadra', () => {
    const definition = [
      line('ACT', { sortOrder: 10 }),
      line('BANCO', { parentCode: 'ACT', sortOrder: 5, accounts: [{ accountCode: '1041', sign: 1 }] }),
      line('EFE', { parentCode: 'ACT', sortOrder: 1, accounts: [{ accountCode: '10', sign: 1 }] }),
      line('CXC', { parentCode: 'ACT', sortOrder: 9, accounts: [{ accountCode: '12', sign: 1 }] }),
      line('PAS_PAT', { sortOrder: 20, sign: -1 }),
      line('PAS', { parentCode: 'PAS_PAT', accounts: [{ accountCode: '40', sign: -1 }] }),
      line('PAT', {
        parentCode: 'PAS_PAT',
        sortOrder: 20,
        accounts: ['50', '60', '70', '79', '94'].map((accountCode) => ({ accountCode, sign: -1 as const })),
      }),
    ];
    const built = buildStatement('balance_sheet', definition, balances);
    const [activo, pasivo] = built.lines;
    expect(activo!.amountCents).toBe(118_000);
    expect(activo!.children.map((c) => c.code)).toEqual(['EFE', 'BANCO', 'CXC']);
    expect(activo!.children[0]!.amountCents).toBe(0);
    expect(activo!.children[1]!.accounts).toEqual([{ code: '1041', name: 'Banco', amountCents: 100_000 }]);
    expect(pasivo!.amountCents).toBe(118_000);
    expect(built.totalCents).toBe(0);
    expect(built.unmapped).toEqual([]);
  });

  it('separa lo oculto y lista lo que no tiene mapeo dentro del alcance', () => {
    const definition = [
      line('RES'),
      line('VTA', { parentCode: 'RES', accounts: [{ accountCode: '70', sign: -1 }] }),
      line('CMP', { parentCode: 'RES', sign: -1, accounts: [{ accountCode: '60', sign: 1 }] }),
      line('NO', { isHidden: true, accounts: [{ accountCode: '79', sign: 1 }] }),
    ];
    const built = buildStatement('income_nature', definition, balances);
    expect(built.totalCents).toBe(50_000);
    expect(built.excluded).toEqual([{ code: 'NO', name: 'Rubro NO', amountCents: -3_000 }]);
    expect(buildStatement('income_function', definition, balances).unmapped.map((u) => u.code)).toEqual([
      '9411',
    ]);
    expect(built.unmapped).toEqual([]);
  });

  it('ordena por código a igual orden', () => {
    const built = buildStatement('income_nature', [line('B'), line('A')], []);
    expect(built.lines.map((l) => l.code)).toEqual(['A', 'B']);
  });
});

describe('PLE', () => {
  const row = (over: Partial<PleRow> = {}): PleRow => ({
    month: 12,
    journalCode: 'VEN',
    cuo: 'VEN000001',
    entryDate: '2026-12-05',
    entryDescription: 'Venta F001-1',
    lineNumber: 1,
    lineDescription: null,
    accountCode: '1212',
    costCenter: null,
    currency: 'PEN',
    thirdPartyDocType: '6',
    thirdPartyDocNumber: '20100070970',
    documentTypeCode: '01',
    documentSeries: 'F001',
    documentNumber: '1',
    documentDate: '2026-12-04',
    dueDate: '2027-01-03',
    debitCents: 11_800,
    creditCents: 0,
    ...over,
  });

  it('arma el nombre del archivo', () => {
    expect(pleFileName({ ruc: '20123456789', year: 2026, month: 3, book: 'diario', hasData: true })).toBe(
      'LE2012345678920260300050100001111.txt',
    );
    expect(pleFileName({ ruc: '20123456789', year: 2026, month: 12, book: 'mayor', hasData: false })).toBe(
      'LE2012345678920261200060100000111.txt',
    );
    expect(isPleBook('diario')).toBe(true);
    expect(isPleBook('toString')).toBe(false);
  });

  it('marca la apertura, el cierre y los movimientos', () => {
    expect(pleCorrelative({ month: 0, journalCode: 'GEN', lineNumber: 3 })).toBe('A3');
    expect(pleCorrelative({ month: 1, journalCode: 'APE', lineNumber: 1 })).toBe('A1');
    expect(pleCorrelative({ month: 13, journalCode: 'GEN', lineNumber: 2 })).toBe('C2');
    expect(pleCorrelative({ month: 12, journalCode: 'CIE', lineNumber: 2 })).toBe('C2');
    expect(pleCorrelative({ month: 5, journalCode: 'VEN', lineNumber: 7 })).toBe('M7');
  });

  it('escribe el Libro Diario 5.1 con los 21 campos', () => {
    const text = pleJournal(
      [
        row(),
        row({
          lineNumber: 2,
          accountCode: '7011',
          debitCents: 0,
          creditCents: -5,
          lineDescription: 'Venta | con\r\nsalto',
          thirdPartyDocType: null,
          thirdPartyDocNumber: null,
          documentTypeCode: null,
          documentSeries: null,
          documentNumber: null,
          documentDate: null,
          dueDate: null,
          costCenter: 'VTA',
        }),
      ],
      2026,
      12,
    );
    const [first, second] = text.split('\r\n');
    expect(first).toBe(
      '20261200|VEN000001|M1|1212|||PEN|6|20100070970|01|F001|1|05/12/2026|03/01/2027|04/12/2026|Venta F001-1||118.00|0.00||1|',
    );
    const fields = second!.split('|');
    expect(fields).toHaveLength(22);
    expect(fields[5]).toBe('VTA');
    expect(fields[9]).toBe('00');
    expect(fields[14]).toBe('05/12/2026');
    expect(fields[15]).toBe('Venta con salto');
    expect(fields[18]).toBe('-0.05');
    expect(text.endsWith('\r\n')).toBe(true);
    expect(pleJournal([], 2026, 12)).toBe('');
  });

  it('escribe el Libro Mayor 6.1 por cuenta con el enlace al diario', () => {
    const text = pleLedger(
      [
        row({ accountCode: '7011', lineNumber: 2 }),
        row({ cuo: 'VEN000002', entryDate: '2026-12-01' }),
        row(),
        row({ cuo: 'VEN000000', lineNumber: 1 }),
        row({ lineNumber: 0 }),
      ],
      2026,
      12,
    );
    const lines = text.trim().split('\r\n');
    expect(lines.map((l) => l.split('|')[1])).toEqual([
      'VEN000002',
      'VEN000000',
      'VEN000001',
      'VEN000001',
      'VEN000001',
    ]);
    expect(lines[2]!.split('|')[2]).toBe('M0');
    expect(lines[4]!.split('|')[19]).toBe('050100&20261200&VEN000001&M2');
  });
});
