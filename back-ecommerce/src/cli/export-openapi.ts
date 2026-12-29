import 'reflect-metadata';
// Antes de AppModule, que valida el entorno al importarse.
import './openapi-env';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '../app.module';
import { API_PREFIX } from '../app.setup';

/**
 * Escribe el documento OpenAPI sin levantar el servidor ni conectarse a la BD (modo
 * `preview`: Nest arma el grafo de módulos sin instanciar proveedores). Lo usa orval para
 * generar los clientes del backoffice y de la tienda (uno o más archivos de salida). Uso, desde esta carpeta: `pnpm build && pnpm openapi:export`.
 */
async function main(): Promise<void> {
  const outputs = (process.argv.length > 2 ? process.argv.slice(2) : ['openapi.json']).map((path) =>
    resolve(path),
  );
  const app = await NestFactory.create(AppModule, { preview: true, logger: ['error'], abortOnError: false });
  app.setGlobalPrefix(API_PREFIX);
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('Commerce E-commerce API').setVersion('1.0').addBearerAuth().build(),
  );
  for (const output of outputs) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify(document, null, 2)}\n`);
    console.warn(`OpenAPI: ${Object.keys(document.paths).length} rutas → ${output}`);
  }
  await app.close();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
