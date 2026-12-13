import { type IncomingMessage, type ServerResponse } from 'node:http';
import { type Params } from 'nestjs-pino';
import { UUID_PATTERN, uuidv7 } from '@commerce/kernel';
import { type AppConfig } from '../../../config/app-config';

export const CORRELATION_HEADER = 'x-correlation-id';

/**
 * Pino con correlation id: se respeta el que envía el BFF (si es un UUID) o se genera
 * uno nuevo; se devuelve en la respuesta y aparece en cada log y en los errores.
 */
export function loggerParams(config: AppConfig): Params {
  return {
    pinoHttp: {
      level: config.logLevel,
      genReqId: (req: IncomingMessage, res: ServerResponse) => {
        const incoming = req.headers[CORRELATION_HEADER];
        const id = typeof incoming === 'string' && UUID_PATTERN.test(incoming) ? incoming : uuidv7();
        res.setHeader(CORRELATION_HEADER, id);
        return id;
      },
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
      autoLogging: { ignore: (req) => req.url?.includes('/health') ?? false },
      ...(config.nodeEnv === 'development'
        ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
        : {}),
    },
  };
}
