import { describe, expect, it } from 'vitest';
import {
  revealedValue,
  routeOf,
  type FieldSpec,
  bodyOf,
  emptyRow,
  fillTemplate,
  redirectTarget,
  formDataOf,
  formPathOf,
  formPathOfServer,
  serverFieldErrors,
  hasFiles,
  initialValues,
  limaLocal,
  schemaFor,
} from './fields';

const LINES: FieldSpec = {
  name: 'lines',
  label: 'Líneas',
  kind: 'lines',
  required: true,
  fields: [
    { name: 'variantId', label: 'Variante', required: true },
    { name: 'quantity', label: 'Cantidad', kind: 'integer', required: true, min: 1 },
    { name: 'unitCostCents', label: 'Costo', kind: 'money' },
  ],
};

describe('initialValues', () => {
  it('lleva los valores del backend a lo que muestran los campos', () => {
    const values = initialValues([
      { name: 'amount', label: 'Monto', kind: 'money', defaultValue: 124990 },
      { name: 'at', label: 'Fecha', kind: 'datetime', defaultValue: '2026-12-26T14:30:00.000Z' },
      { name: 'tags', label: 'Etiquetas', kind: 'list', defaultValue: ['a', 'b'] },
      { name: 'rules', label: 'Reglas', kind: 'json', defaultValue: { x: 1 } },
      { name: 'active', label: 'Activo', kind: 'checkbox', defaultValue: true },
      { name: 'note', label: 'Nota', defaultValue: null },
      { name: 'file', label: 'Archivo', kind: 'file' },
      LINES,
    ]);
    expect(values).toEqual({
      f0: '1249.90',
      f1: '2026-12-26T09:30',
      f2: 'a\nb',
      f3: '{\n  "x": 1\n}',
      f4: true,
      f5: '',
      f6: null,
      f7: [{ f0: '', f1: '', f2: '' }],
    });
  });

  it('carga las filas existentes y completa hasta el mínimo', () => {
    const values = initialValues([
      { ...LINES, minItems: 2, defaultValue: [{ variantId: 'v1', quantity: 3, unitCostCents: 500 }] },
    ]);
    expect(values.f0).toEqual([
      { f0: 'v1', f1: '3', f2: '5.00' },
      { f0: '', f1: '', f2: '' },
    ]);
    expect(emptyRow(LINES)).toEqual({ f0: '', f1: '', f2: '' });
  });

  it('convierte la hora a Lima y deja vacía una fecha inválida', () => {
    expect(limaLocal('2026-01-01T03:05:00Z')).toBe('2025-12-31T22:05');
    expect(limaLocal('no')).toBe('');
  });
});

describe('schemaFor', () => {
  const errorsOf = (fields: FieldSpec[], values: Record<string, unknown>) => {
    const result = schemaFor(fields).safeParse(values);
    return result.success
      ? []
      : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  };

  it('valida obligatorios, números, montos, correos, longitud, rango y JSON', () => {
    const fields: FieldSpec[] = [
      { name: 'a', label: 'A', required: true },
      { name: 'b', label: 'B', kind: 'integer' },
      { name: 'c', label: 'C', kind: 'money' },
      { name: 'd', label: 'D', kind: 'email' },
      { name: 'e', label: 'E', maxLength: 3 },
      { name: 'f', label: 'F', kind: 'number', min: 0, max: 10 },
      { name: 'g', label: 'G', kind: 'json' },
      { name: 'h', label: 'H', kind: 'number' },
    ];
    expect(
      errorsOf(fields, { f0: ' ', f1: '1.5', f2: '1.234', f3: 'x', f4: 'abcd', f5: '11', f6: '{', f7: 'z' }),
    ).toEqual([
      'f0: Obligatorio',
      'f1: Número entero',
      'f2: Monto con hasta 2 decimales',
      'f3: Correo no válido',
      'f4: Máximo 3 caracteres',
      'f5: Máximo 10',
      'f6: JSON no válido',
      'f7: Número no válido',
    ]);
    expect(
      errorsOf(fields, { f0: 'x', f1: '', f2: '10.5', f3: '', f4: 'ab', f5: '-1', f6: '', f7: '' }),
    ).toEqual(['f5: Mínimo 0']);
  });

  it('valida las líneas y su mínimo', () => {
    expect(errorsOf([LINES], { f0: [] })).toEqual(['f0: Agrega al menos una línea']);
    expect(errorsOf([{ ...LINES, minItems: 2 }], { f0: [] })).toEqual(['f0: Agrega al menos 2 líneas']);
    expect(errorsOf([LINES], { f0: [{ f0: 'v', f1: '0', f2: '' }] })).toEqual(['f0.0.f1: Mínimo 1']);
  });

  it('exige el archivo solo si es obligatorio', () => {
    const file = new File(['a'], 'a.csv');
    expect(
      errorsOf([{ name: 'file', label: 'Archivo', kind: 'file', required: true }], { f0: null }),
    ).toEqual(['f0: Elige un archivo']);
    expect(
      errorsOf([{ name: 'file', label: 'Archivo', kind: 'file', required: true }], { f0: file }),
    ).toEqual([]);
    expect(errorsOf([{ name: 'file', label: 'Archivo', kind: 'file' }], { f0: null })).toEqual([]);
    expect(errorsOf([{ name: 'ok', label: 'Ok', kind: 'checkbox' }], { f0: false })).toEqual([]);
  });
});

describe('bodyOf', () => {
  it('convierte cada tipo, anida por puntos y omite los vacíos', () => {
    const fields: FieldSpec[] = [
      { name: 'good.description', label: 'Bien' },
      { name: 'good.amountCents', label: 'Monto', kind: 'money' },
      { name: 'qty', label: 'Cantidad', kind: 'integer' },
      { name: 'rate', label: 'Tasa', kind: 'number' },
      { name: 'at', label: 'Hora', kind: 'datetime' },
      { name: 'codes', label: 'Códigos', kind: 'list' },
      { name: 'rules', label: 'Reglas', kind: 'json' },
      { name: 'active', label: 'Activo', kind: 'checkbox' },
      { name: 'note', label: 'Nota' },
      { name: 'assignee', label: 'Responsable', emptyAs: 'null' },
      { name: 'on', label: 'Día', kind: 'date' },
    ];
    const body = bodyOf(
      fields,
      {
        f0: ' Polo ',
        f1: '12.34',
        f2: '3',
        f3: '0.5',
        f4: '2026-12-26T09:30',
        f5: 'A, B\nC',
        f6: '{"x":1}',
        f7: false,
        f8: '  ',
        f9: '',
        f10: '2026-12-26',
      },
      { version: 4, good: { type: 'product' } },
    );
    expect(body).toEqual({
      version: 4,
      good: { type: 'product', description: 'Polo', amountCents: 1234 },
      qty: 3,
      rate: 0.5,
      at: '2026-12-26T14:30:00.000Z',
      codes: ['A', 'B', 'C'],
      rules: { x: 1 },
      active: false,
      assignee: null,
      on: '2026-12-26',
    });
  });

  it('convierte las líneas y deja el archivo para el multipart', () => {
    const file = new File(['x'], 'x.csv');
    const fields: FieldSpec[] = [LINES, { name: 'file', label: 'Archivo', kind: 'file' }];
    expect(bodyOf(fields, { f0: [{ f0: 'v1', f1: '2', f2: '' }], f1: file })).toEqual({
      lines: [{ variantId: 'v1', quantity: 2 }],
      file,
    });
    expect(bodyOf(fields, { f0: 'roto', f1: null })).toEqual({ lines: [] });
    expect(bodyOf([{ name: 'x', label: 'X' }], {})).toEqual({});
    expect(hasFiles(fields)).toBe(true);
    expect(hasFiles([LINES])).toBe(false);
  });

  it('omite o anula una lista de líneas vacía según emptyAs', () => {
    const rows: FieldSpec['fields'] = [{ name: 'amount', label: 'Monto', kind: 'integer' }];
    const omit: FieldSpec[] = [
      { name: 'lines', label: 'Líneas', kind: 'lines', emptyAs: 'omit', fields: rows },
    ];
    expect(bodyOf(omit, { f0: [] })).toEqual({});
    const nulled: FieldSpec[] = [
      { name: 'lines', label: 'Líneas', kind: 'lines', emptyAs: 'null', fields: rows },
    ];
    expect(bodyOf(nulled, { f0: [] })).toEqual({ lines: null });
    const kept: FieldSpec[] = [{ name: 'lines', label: 'Líneas', kind: 'lines', fields: rows }];
    expect(bodyOf(kept, { f0: [] })).toEqual({ lines: [] });
  });

  it('sobrescribe un valor que no es objeto al anidar', () => {
    expect(bodyOf([{ name: 'a.b', label: 'B' }], { f0: 'x' }, { a: 1 })).toEqual({ a: { b: 'x' } });
  });
});

describe('formDataOf', () => {
  it('manda los archivos tal cual y lo demás como texto', () => {
    const file = new File(['x'], 'x.csv');
    const data = formDataOf({ file, dryRun: true, meta: { a: 1 }, none: null, skip: undefined });
    expect(data.get('file')).toBeInstanceOf(File);
    expect(data.get('dryRun')).toBe('true');
    expect(data.get('meta')).toBe('{"a":1}');
    expect(data.has('none')).toBe(false);
    expect(data.has('skip')).toBe(false);
  });
});

describe('formPathOf', () => {
  const fields: FieldSpec[] = [{ name: 'note', label: 'Nota' }, LINES];

  it('ubica los errores del backend en su campo', () => {
    expect(formPathOf(fields, 'note')).toBe('f0');
    expect(formPathOf(fields, 'lines')).toBe('f1');
    expect(formPathOf(fields, 'lines.0.quantity')).toBe('f1.0.f1');
    expect(formPathOf(fields, 'lines.2')).toBe('f1');
    expect(formPathOf(fields, 'lines.x')).toBe('f1');
    expect(formPathOf(fields, 'lines.1.unknown')).toBe('f1');
    expect(formPathOf(fields, 'other')).toBeNull();
  });
});

describe('fillTemplate', () => {
  it('rellena con la respuesta y deja lo que falta', () => {
    expect(fillTemplate('/compras/{id}?n={number}', { id: 'a b', number: 7 })).toBe('/compras/a%20b?n=7');
    expect(fillTemplate('/x/{id}', null)).toBeNull();
    expect(fillTemplate('/x/{id}', { id: { nested: true } })).toBeNull();
    expect(fillTemplate('/compras/recepciones/{receipt.id}', { receipt: { id: 'r1' } })).toBe(
      '/compras/recepciones/r1',
    );
  });

  it('redirects only with a complete target', () => {
    expect(redirectTarget(undefined, { id: 'a' })).toBeNull();
    expect(redirectTarget('/x/{id}', {})).toBeNull();
    expect(redirectTarget('/x/{id}', { id: 'a' })).toBe('/x/a');
  });
});

describe('translateValidation', () => {
  it('traduce los mensajes comunes de class-validator y deja los demás', async () => {
    const { translateValidation } = await import('./fields');
    expect(translateValidation('note must be longer than or equal to 3 characters')).toBe(
      'Mínimo 3 caracteres',
    );
    expect(translateValidation('name must be shorter than or equal to 80 characters')).toBe(
      'Máximo 80 caracteres',
    );
    expect(translateValidation('quantity must not be less than 1')).toBe('Mínimo 1');
    expect(translateValidation('rate must not be greater than 100')).toBe('Máximo 100');
    expect(translateValidation('kind must be one of the following values: a, b')).toBe('Valor no permitido');
    expect(translateValidation('userId must be a UUID')).toBe('Identificador no válido');
    expect(translateValidation('El RUC no es válido')).toBe('El RUC no es válido');
  });

  it('valida el mínimo de caracteres', () => {
    const result = schemaFor([{ name: 'note', label: 'Nota', minLength: 3 }]).safeParse({ f0: 'ab' });
    expect(result.success ? [] : result.error.issues.map((issue) => issue.message)).toEqual([
      'Mínimo 3 caracteres',
    ]);
  });
});

describe('pares y selección múltiple', () => {
  it('convierte «nombre: valor» y la selección múltiple', async () => {
    const { pairsOf } = await import('./fields');
    expect(pairsOf('Talla: M, Color: Rojo')).toEqual({ Talla: 'M', Color: 'Rojo' });
    expect(pairsOf('')).toEqual({});
    expect(pairsOf('Talla M')).toBeNull();
    expect(pairsOf('Talla:')).toBeNull();
    const fields: FieldSpec[] = [
      { name: 'optionValues', label: 'Opciones', kind: 'pairs', defaultValue: { Talla: 'M' } },
      { name: 'ids', label: 'Categorías', kind: 'multiselect', defaultValue: ['a'], required: true },
    ];
    expect(initialValues(fields)).toEqual({ f0: 'Talla: M', f1: ['a'] });
    expect(initialValues([{ name: 'ids', label: 'X', kind: 'multiselect' }])).toEqual({ f0: [] });
    expect(bodyOf(fields, { f0: 'Talla: L, Color: Azul', f1: ['a', 'b'] })).toEqual({
      optionValues: { Talla: 'L', Color: 'Azul' },
      ids: ['a', 'b'],
    });
    expect(bodyOf(fields, { f0: '', f1: 'x' })).toEqual({ ids: [] });
    const issues = schemaFor(fields).safeParse({ f0: 'mal', f1: [] });
    expect(issues.success ? [] : issues.error.issues.map((issue) => issue.message)).toEqual([
      'Usa «nombre: valor», separados por comas',
      'Elige al menos una opción',
    ]);
  });
});

describe('revealedValue', () => {
  const reveal = { field: 'temporaryPassword', title: 'Contraseña temporal', description: 'Una sola vez.' };

  it('toma el texto de la respuesta, también por una ruta con puntos', () => {
    expect(revealedValue(reveal, { id: 'u1', temporaryPassword: 'abc-123' })).toBe('abc-123');
    expect(revealedValue({ ...reveal, field: 'secret.value' }, { secret: { value: 'x' } })).toBe('x');
  });

  it('muestra también un número (p. ej. el conteo de una vista previa)', () => {
    expect(revealedValue({ ...reveal, field: 'count' }, { count: 0 })).toBe('0');
  });

  it('no muestra nada si falta, está vacío o no es texto ni número', () => {
    expect(revealedValue(undefined, { temporaryPassword: 'abc' })).toBeNull();
    expect(revealedValue(reveal, undefined)).toBeNull();
    expect(revealedValue(reveal, { temporaryPassword: '' })).toBeNull();
    expect(revealedValue(reveal, { temporaryPassword: true })).toBeNull();
  });
});

describe('routeOf', () => {
  it('pone los campos de ruta en la URL y los quita del cuerpo', () => {
    expect(routeOf('/x/{scope}', ['scope'], { scope: 'a b', meanRating: 4 })).toEqual({
      path: '/x/a%20b',
      rest: { meanRating: 4 },
    });
  });

  it('deja la ruta y el cuerpo igual sin campos de ruta', () => {
    const body = { a: 1 };
    expect(routeOf('/x', [], body)).toEqual({ path: '/x', rest: body });
  });
});

describe('list de enteros', () => {
  const field: FieldSpec = {
    name: 'points',
    label: 'Puntos',
    kind: 'list',
    listOf: 'integer',
    required: true,
  };

  it('envía cada elemento como número', () => {
    expect(bodyOf([field], { f0: '500, 1000\n2000' })).toEqual({ points: [500, 1000, 2000] });
  });

  it('rechaza lo que no es entero', () => {
    expect(schemaFor([field]).safeParse({ f0: '500, mil' }).success).toBe(false);
    expect(schemaFor([field]).safeParse({ f0: '500, 1000' }).success).toBe(true);
  });
});

describe('serverFieldErrors', () => {
  it('reads class-validator errors and domain issues with bracket paths', () => {
    expect(
      serverFieldErrors({
        errors: [{ field: 'name', messages: ['name should not be empty'] }],
        details: { issues: [{ field: 'lines[0].quantity', message: 'La cantidad es un entero' }] },
      }),
    ).toEqual([
      { field: 'name', messages: ['name should not be empty'] },
      { field: 'lines.0.quantity', messages: ['La cantidad es un entero'] },
    ]);
    expect(serverFieldErrors(null)).toEqual([]);
  });
});

describe('formPathOfServer', () => {
  const fields: FieldSpec[] = [
    { name: 'order.buyer.email', label: 'Correo' },
    {
      name: 'order.lines',
      label: 'Líneas',
      kind: 'lines',
      fields: [
        { name: 'sku', label: 'SKU' },
        { name: 'quantity', label: 'Cantidad', kind: 'integer' },
      ],
    },
  ];

  it('maps a path relative to the nested object', () => {
    expect(formPathOfServer(fields, 'buyer.email')).toBe('f0');
    expect(formPathOfServer(fields, 'lines.0.quantity')).toBe('f1.0.f1');
    expect(formPathOfServer(fields, 'order.lines.1.sku')).toBe('f1.1.f0');
    expect(formPathOfServer(fields, 'shipTo.phone')).toBeNull();
  });
});
