import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Estados financieros (doc 16 §11, fase B): se arman con un **mapeo de cuentas a rubros**
 * configurable por el contador. Puro: sin infraestructura.
 *
 * - Un rubro (`line`) suma sus cuentas o sus rubros hijos, nunca ambos.
 * - Una cuenta mapeada vale para ella y sus subcuentas (el código del PCGE es jerárquico): cada
 *   cuenta imputable con saldo va al mapeo **más específico** (el código más largo que la contiene).
 * - El monto de una cuenta es `(debe − haber) × signo del mapeo`; el de un rubro con hijos es
 *   `Σ hijo × signo del hijo`. Así se presenta en positivo lo que corresponde y se resta lo demás.
 * - Un rubro **oculto** (raíz, sin hijos) guarda lo que a propósito no se presenta (p. ej. la 79 en
 *   el estado por naturaleza); lo que está en el alcance del estado y no tiene mapeo se informa.
 */
export const STATEMENTS = ['balance_sheet', 'income_nature', 'income_function'] as const;
export type StatementKind = (typeof STATEMENTS)[number];

/** Elementos del PCGE cuyos saldos deben estar mapeados en cada estado. */
export const STATEMENT_SCOPE: Readonly<Record<StatementKind, readonly number[]>> = {
  // El resultado del ejercicio (elementos 6 a 9) va dentro del patrimonio hasta el cierre anual.
  balance_sheet: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  income_nature: [6, 7],
  income_function: [6, 7, 9],
};

export const STATEMENT_LIMITS = { lines: 200, accountsPerLine: 100 } as const;

const CODE = /^[A-Z][A-Z0-9_]{0,19}$/;

export type Sign = 1 | -1;

export interface StatementAccount {
  readonly accountCode: string;
  readonly sign: Sign;
}

export interface StatementLineInput {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  readonly sortOrder: number;
  readonly sign: Sign;
  readonly isHidden: boolean;
  readonly accounts: readonly StatementAccount[];
}

export interface StatementIssue {
  readonly line: string | null;
  readonly field: string;
  readonly message: string;
}

export function isStatementKind(value: string): value is StatementKind {
  return (STATEMENTS as readonly string[]).includes(value);
}

/**
 * Valida la definición completa de un estado (se reemplaza entera): códigos únicos en mayúsculas,
 * padres existentes y sin ciclos, rubros con cuentas sin hijos, ocultos en la raíz y sin hijos,
 * cuentas existentes y cada una una sola vez en el estado. 422 `accounting.invalid_statement`.
 */
export function validateStatementDefinition(
  statement: string,
  input: readonly StatementLineInput[],
  knownAccounts: ReadonlySet<string>,
): Result<StatementLineInput[], DomainError> {
  if (!isStatementKind(statement)) {
    return err(
      DomainError.validation('accounting.invalid_statement', 'Estado financiero desconocido', {
        issues: [{ line: null, field: 'statement', message: `Use ${STATEMENTS.join(', ')}` }],
      }),
    );
  }
  const issues: StatementIssue[] = [];
  const add = (line: string | null, field: string, message: string) => issues.push({ line, field, message });
  if (input.length === 0 || input.length > STATEMENT_LIMITS.lines) {
    add(null, 'lines', `Entre 1 y ${STATEMENT_LIMITS.lines} rubros`);
  }
  const lines = input.map((line) => ({
    ...line,
    code: line.code.trim(),
    name: line.name.trim(),
    parentCode: line.parentCode === null || line.parentCode.trim() === '' ? null : line.parentCode.trim(),
  }));
  const byCode = new Map<string, StatementLineInput>();
  for (const line of lines) {
    if (!CODE.test(line.code)) add(line.code, 'code', 'Código en mayúsculas, dígitos o «_» (hasta 20)');
    else if (byCode.has(line.code)) add(line.code, 'code', 'Código repetido');
    byCode.set(line.code, line);
    if (line.name.length === 0 || line.name.length > 160)
      add(line.code, 'name', 'Nombre de 1 a 160 caracteres');
    if (line.sign !== 1 && line.sign !== -1) add(line.code, 'sign', 'El signo es 1 o -1');
    if (!Number.isInteger(line.sortOrder) || line.sortOrder < 0 || line.sortOrder > 9_999) {
      add(line.code, 'sortOrder', 'Orden entero de 0 a 9 999');
    }
    if (line.accounts.length > STATEMENT_LIMITS.accountsPerLine) {
      add(line.code, 'accounts', `Hasta ${STATEMENT_LIMITS.accountsPerLine} cuentas por rubro`);
    }
  }
  const children = new Map<string, number>();
  for (const line of lines) {
    if (line.parentCode === null) continue;
    if (!byCode.has(line.parentCode)) add(line.code, 'parentCode', `No existe el rubro ${line.parentCode}`);
    else children.set(line.parentCode, (children.get(line.parentCode) ?? 0) + 1);
    if (line.isHidden) add(line.code, 'isHidden', 'Un rubro oculto va en la raíz');
  }
  for (const line of lines) {
    const seen = new Set<string>([line.code]);
    let parent = line.parentCode;
    while (parent !== null) {
      if (seen.has(parent)) {
        add(line.code, 'parentCode', 'Los rubros forman un ciclo');
        break;
      }
      seen.add(parent);
      parent = byCode.get(parent)?.parentCode ?? null;
    }
    const hasChildren = (children.get(line.code) ?? 0) > 0;
    if (hasChildren && line.accounts.length > 0) {
      add(line.code, 'accounts', 'Un rubro con rubros hijos no lleva cuentas');
    }
    if (hasChildren && line.isHidden) add(line.code, 'isHidden', 'Un rubro oculto no tiene hijos');
  }
  const mapped = new Set<string>();
  for (const line of lines) {
    for (const account of line.accounts) {
      if (!knownAccounts.has(account.accountCode)) {
        add(line.code, 'accounts', `No existe la cuenta ${account.accountCode}`);
      } else if (mapped.has(account.accountCode)) {
        add(line.code, 'accounts', `La cuenta ${account.accountCode} ya está en otro rubro`);
      }
      mapped.add(account.accountCode);
      if (account.sign !== 1 && account.sign !== -1) add(line.code, 'accounts', 'El signo es 1 o -1');
    }
  }
  if (issues.length > 0) {
    return err(
      DomainError.validation(
        'accounting.invalid_statement',
        'La definición del estado financiero no es válida',
        {
          issues,
        },
      ),
    );
  }
  return ok(lines);
}

export interface AccountBalance {
  readonly code: string;
  readonly name: string;
  readonly element: number;
  /** Debe − haber acumulado. */
  readonly balanceCents: number;
}

export interface StatementNode {
  readonly code: string;
  readonly name: string;
  readonly sign: Sign;
  readonly amountCents: number;
  readonly accounts: readonly {
    readonly code: string;
    readonly name: string;
    readonly amountCents: number;
  }[];
  readonly children: readonly StatementNode[];
}

export interface BuiltStatement {
  readonly lines: readonly StatementNode[];
  /** Σ rubros raíz × signo: 0 en la situación financiera que cuadra; el resultado en los demás. */
  readonly totalCents: number;
  readonly excluded: readonly {
    readonly code: string;
    readonly name: string;
    readonly amountCents: number;
  }[];
  readonly unmapped: readonly {
    readonly code: string;
    readonly name: string;
    readonly balanceCents: number;
  }[];
}

export function buildStatement(
  statement: StatementKind,
  lines: readonly StatementLineInput[],
  balances: readonly AccountBalance[],
): BuiltStatement {
  const mappings = lines
    .flatMap((line) => line.accounts.map((account) => ({ ...account, line: line.code })))
    .sort((a, b) => b.accountCode.length - a.accountCode.length);
  const byLine = new Map<string, { code: string; name: string; amountCents: number }[]>();
  const unmapped: { code: string; name: string; balanceCents: number }[] = [];
  const scope = STATEMENT_SCOPE[statement];
  for (const balance of balances) {
    if (balance.balanceCents === 0) continue;
    const mapping = mappings.find((m) => balance.code.startsWith(m.accountCode));
    if (mapping === undefined) {
      if (scope.includes(balance.element)) {
        unmapped.push({ code: balance.code, name: balance.name, balanceCents: balance.balanceCents });
      }
      continue;
    }
    const list = byLine.get(mapping.line) ?? [];
    list.push({ code: balance.code, name: balance.name, amountCents: balance.balanceCents * mapping.sign });
    byLine.set(mapping.line, list);
  }
  const ordered = [...lines].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  const node = (line: StatementLineInput): StatementNode => {
    const kids = ordered.filter((child) => child.parentCode === line.code).map(node);
    const accounts = (byLine.get(line.code) ?? []).sort((a, b) => a.code.localeCompare(b.code));
    const amountCents =
      kids.length > 0
        ? kids.reduce((sum, kid) => sum + kid.amountCents * kid.sign, 0)
        : accounts.reduce((sum, account) => sum + account.amountCents, 0);
    return { code: line.code, name: line.name, sign: line.sign, amountCents, accounts, children: kids };
  };
  const roots = ordered.filter((line) => line.parentCode === null);
  const visible = roots.filter((line) => !line.isHidden).map(node);
  const excluded = roots
    .filter((line) => line.isHidden)
    .map(node)
    .map(({ code, name, amountCents }) => ({ code, name, amountCents }));
  return {
    lines: visible,
    totalCents: visible.reduce((sum, root) => sum + root.amountCents * root.sign, 0),
    excluded,
    unmapped: unmapped.sort((a, b) => a.code.localeCompare(b.code)),
  };
}
