// Hook PostToolUse de Claude Code: formatea con Prettier el archivo recién editado.
// Nunca bloquea: si Prettier falla o el tipo no aplica, termina sin error.
import { execFileSync } from 'node:child_process';
import { extname, join } from 'node:path';

const FORMATTABLE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.css']);

let input = '';
for await (const chunk of process.stdin) input += chunk;
const payload = JSON.parse(input || '{}');
const file = payload.tool_response?.filePath ?? payload.tool_input?.file_path;
if (!file || !FORMATTABLE.has(extname(file).toLowerCase())) process.exit(0);

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
try {
  execFileSync(
    process.execPath,
    [
      join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs'),
      '--write',
      '--ignore-unknown',
      '--log-level',
      'warn',
      file,
    ],
    { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] },
  );
} catch {
  // Formatear es una ayuda, no una regla: el lint de CI es quien exige el formato.
}
