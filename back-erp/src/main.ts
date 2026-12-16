import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { AppConfig } from './config/app-config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    // La firma de los eventos del e-commerce cubre los bytes del cuerpo (ADR 0003).
    rawBody: true,
  });
  configureApp(app, 'Commerce ERP API');
  await app.listen(app.get(AppConfig).port);
}

void bootstrap();
