import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { CommandBus } from '@nestjs/cqrs';
import { type DomainError, type Result } from '@commerce/kernel';
import { AppModule } from '../app.module';
import { BootstrapAdminCommand, type CreatedStaffUser } from '../modules/iam/application/user-administration';

/**
 * Crea el PRIMER administrador (solo si no hay usuarios). Uso, desde back-erp:
 *   pnpm build
 *   pnpm iam:bootstrap-admin --email admin@empresa.pe --name "Nombre Apellido"
 * Imprime una contraseña temporal; al entrar se exige cambiarla y activar 2FA.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { email: { type: 'string' }, name: { type: 'string' } },
  });
  if (!values.email || !values.name) {
    console.error('Uso: pnpm iam:bootstrap-admin --email <correo> --name "<nombre completo>"');
    return 2;
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app
      .get(CommandBus)
      .execute<BootstrapAdminCommand, Result<CreatedStaffUser, DomainError>>(
        new BootstrapAdminCommand(values.email, values.name),
      );
    if (!result.ok) {
      console.error(`✖ ${result.error.message} (${result.error.code})`);
      return 1;
    }
    process.stdout.write(
      [
        `✔ Administrador creado: ${result.value.email}`,
        `  Contraseña temporal (se muestra una sola vez): ${result.value.temporaryPassword}`,
        '  Al entrar se te pedirá cambiarla y activar la verificación en dos pasos.',
        '',
      ].join('\n'),
    );
    return 0;
  } finally {
    await app.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
