// Hook PreToolUse de Claude Code: bloquea la edición de archivos .env (secretos).
// Permite .env.example. Código de salida 2 = bloquear y explicar el motivo a Claude.
import { basename } from 'node:path';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const payload = JSON.parse(input || '{}');
const file = payload.tool_input?.file_path ?? payload.tool_input?.notebook_path ?? '';
const name = basename(String(file));

if (/^\.env(\..+)?$/.test(name) && name !== '.env.example') {
  process.stderr.write(
    `Bloqueado: ${name} contiene secretos y no se edita desde Claude. ` +
      'Actualiza .env.example y pide al usuario que cambie su .env.\n',
  );
  process.exit(2);
}
