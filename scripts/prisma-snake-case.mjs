// Agrega @map("snake_case") a los campos escalares camelCase y @@map a los enums
// en todos los archivos .prisma de una carpeta. Idempotente: no toca lo que ya tiene @map.
// Uso: node scripts/prisma-snake-case.mjs back-ecommerce/prisma/schema
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('Indica la carpeta del esquema');

const files = readdirSync(dir).filter((f) => f.endsWith('.prisma'));
const sources = Object.fromEntries(files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const all = Object.values(sources).join('\n');
const models = new Set([...all.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]));

const snake = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

for (const [file, src] of Object.entries(sources)) {
  let block = null; // 'model' | 'enum' | null
  let enumName = null;
  let enumHasMap = false;
  const out = [];
  for (const line of src.split('\n')) {
    const open = line.match(/^(model|enum|type|view)\s+(\w+)\s*\{/);
    if (open) {
      block = open[1];
      enumName = open[2];
      enumHasMap = false;
      out.push(line);
      continue;
    }
    if (block && /^\}/.test(line)) {
      if (block === 'enum' && !enumHasMap) out.push(`  @@map("${snake(enumName)}")`);
      block = null;
      out.push(line);
      continue;
    }
    if (block === 'enum') {
      if (/@@map\(/.test(line)) enumHasMap = true;
      out.push(line);
      continue;
    }
    if (block === 'model') {
      const field = line.match(/^(\s+)(\w+)(\s+)(\w+)(\[\]|\?)?(.*)$/);
      if (field && !line.trim().startsWith('@@') && !line.trim().startsWith('//')) {
        const [, indent, name, gap, type, mod = '', rest] = field;
        const isRelation = models.has(type);
        if (!isRelation && /[A-Z]/.test(name) && !/@map\(/.test(rest)) {
          out.push(`${indent}${name}${gap}${type}${mod} @map("${snake(name)}")${rest}`);
          continue;
        }
      }
    }
    out.push(line);
  }
  writeFileSync(join(dir, file), out.join('\n'));
}
console.log(`OK: ${files.length} archivos, ${models.size} modelos`);
