import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppConfig } from './config/app-config';
import { clientIpMiddleware } from './shared/infrastructure/http/client-ip';
import {
  ProblemDetailsFilter,
  RequestValidationException,
} from './shared/infrastructure/http/problem-details';

export const API_PREFIX = 'api/v1';

/** Configuración HTTP común a `main.ts` y a las pruebas e2e (mismo comportamiento). */
export function configureApp(app: INestApplication, title: string): void {
  const config = app.get(AppConfig);
  app.useLogger(app.get(Logger));
  app.use(helmet());
  // IP real del cliente (BFF con secreto, Vercel o socket) para logs, auditoría y límite por IP.
  app.use(clientIpMiddleware(config.clientIp));
  app.enableCors({ origin: config.corsOrigins, credentials: true });
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) => RequestValidationException.fromValidationErrors(errors),
    }),
  );
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableShutdownHooks();

  if (config.swaggerEnabled) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle(title).setVersion('1.0').addBearerAuth().build(),
    );
    SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: 'api/docs-json' });
  }
}
