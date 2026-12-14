import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { AppConfig } from './config/app-config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    // Bytes exactos del cuerpo para verificar firmas (eventos del ERP, webhooks de Culqi).
    rawBody: true,
  });
  configureApp(app, 'Commerce E-commerce API');
  await app.listen(app.get(AppConfig).port);
}

void bootstrap();
