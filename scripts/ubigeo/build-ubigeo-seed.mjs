#!/usr/bin/env node
/**
 * Genera la semilla del Ubigeo INEI (departamento / provincia / distrito) para las dos BD a partir
 * del CSV de distritos de https://github.com/jmcastagnetto/ubigeo-peru-aumentado (MIT).
 *
 * Uso: node scripts/ubigeo/build-ubigeo-seed.mjs <ruta a ubigeo_distrito.csv> [<commit del origen>]
 *
 * Valida antes de escribir (si algo falla, no escribe nada):
 * - código INEI de 6 dígitos y único (las filas sin código INEI se omiten y se listan);
 * - cada departamento (2 dígitos) y provincia (4 dígitos) con un solo nombre;
 * - 25 departamentos, nombres en mayúsculas y dentro del largo de las columnas.
 *
 * Escribe `back-ecommerce/prisma/seed/02_ubigeo.sql` y `back-erp/prisma/seed/03_ubigeo.sql`
 * (idénticos e idempotentes: `ON CONFLICT (code) DO UPDATE`, sin tocar `is_active`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://github.com/jmcastagnetto/ubigeo-peru-aumentado (ubigeo_distrito.csv)';
const LICENSE = 'MIT License — Copyright (c) 2021 Jesus M. Castagnetto';
const LIMITS = { department: 80, province: 80, district: 120 };
const NAME = /^[A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ .'-]*$/;

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TARGETS = [
  join(root, 'back-ecommerce', 'prisma', 'seed', '02_ubigeo.sql'),
  join(root, 'back-erp', 'prisma', 'seed', '03_ubigeo.sql'),
];

/** CSV RFC 4180 (comillas dobles, comas dentro de comillas). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  if (row.some((value) => value !== '')) rows.push(row);
  return rows;
}

/** Arma y valida los distritos; devuelve `{ districts, skipped, errors }`. */
export function buildDistricts(rows) {
  const [header, ...data] = rows;
  const col = (name) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Falta la columna «${name}» en el CSV`);
    return index;
  };
  const [inei, department, province, district] = ['inei', 'departamento', 'provincia', 'distrito'].map(col);
  const errors = [];
  const skipped = [];
  const districts = new Map();
  const departments = new Map();
  const provinces = new Map();
  for (const row of data) {
    const code = row[inei]?.trim() ?? '';
    const names = {
      department: (row[department] ?? '').trim().replace(/\s+/g, ' '),
      province: (row[province] ?? '').trim().replace(/\s+/g, ' '),
      district: (row[district] ?? '').trim().replace(/\s+/g, ' '),
    };
    if (!/^\d{6}$/.test(code)) {
      skipped.push(`${code || '(vacío)'} ${names.department} / ${names.province} / ${names.district}`);
      continue;
    }
    if (districts.has(code)) errors.push(`Código repetido: ${code}`);
    for (const [kind, value] of Object.entries(names)) {
      if (!NAME.test(value)) errors.push(`${code}: ${kind} inválido «${value}»`);
      if (value.length > LIMITS[kind]) errors.push(`${code}: ${kind} supera ${LIMITS[kind]} caracteres`);
    }
    for (const [map, key, value] of [
      [departments, code.slice(0, 2), names.department],
      [provinces, code.slice(0, 4), names.province],
    ]) {
      const known = map.get(key);
      if (known !== undefined && known !== value)
        errors.push(`${key} tiene dos nombres: «${known}» y «${value}»`);
      map.set(key, value);
    }
    districts.set(code, { code, ...names });
  }
  if (departments.size !== 25) errors.push(`Se esperaban 25 departamentos y hay ${departments.size}`);
  return {
    districts: [...districts.values()].sort((a, b) => a.code.localeCompare(b.code)),
    provinces: provinces.size,
    skipped,
    errors,
  };
}

const sqlText = (value) => `'${value.replace(/'/g, "''")}'`;

export function renderSql({ districts, provinces, skipped }, commit) {
  const values = districts
    .map(
      (d) =>
        `  (${sqlText(d.code)}, ${sqlText(d.code.slice(0, 2))}, ${sqlText(d.code.slice(0, 4))}, ` +
        `${sqlText(d.department)}, ${sqlText(d.province)}, ${sqlText(d.district)})`,
    )
    .join(',\n');
  return `-- Ubigeo INEI: ${districts.length} distritos, ${provinces} provincias, 25 departamentos.
-- GENERADO por scripts/ubigeo/build-ubigeo-seed.mjs: no editar a mano.
-- Origen: ${SOURCE}${commit ? `, commit ${commit}` : ''}.
-- ${LICENSE}.
-- ⚠️ Datos de 2021: contrastar con el listado vigente del INEI (distritos creados después).
${skipped.length === 0 ? '' : `-- Omitidos por no tener código INEI: ${skipped.join('; ')}.\n`}
INSERT INTO ubigeos (code, department_code, province_code, department, province, district) VALUES
${values}
ON CONFLICT (code) DO UPDATE SET
  department_code = EXCLUDED.department_code,
  province_code = EXCLUDED.province_code,
  department = EXCLUDED.department,
  province = EXCLUDED.province,
  district = EXCLUDED.district;
`;
}

function main() {
  const [csvPath, commit] = process.argv.slice(2);
  if (!csvPath) {
    console.error('Uso: node scripts/ubigeo/build-ubigeo-seed.mjs <ubigeo_distrito.csv> [<commit>]');
    process.exit(2);
  }
  const result = buildDistricts(parseCsv(readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '')));
  if (result.errors.length > 0) {
    console.error(`El CSV no pasó la validación:\n- ${result.errors.join('\n- ')}`);
    process.exit(1);
  }
  const sql = renderSql(result, commit);
  for (const target of TARGETS) writeFileSync(target, sql, 'utf8');
  console.log(`✔ ${result.districts.length} distritos y ${result.provinces} provincias`);
  for (const line of result.skipped) console.log(`  omitido (sin código INEI): ${line}`);
  for (const target of TARGETS) console.log(`  → ${target}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
