import { Global, Injectable, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerModule, ThrottlerStorageService, type ThrottlerStorage } from '@nestjs/throttler';
import { type Request } from 'express';
import { Redis } from 'ioredis';
import { AppConfig } from '../../../config/app-config';
import { clientIpOf } from '../http/client-ip';
import { RATE_LIMIT_THROTTLER, RateLimitGuard } from './rate-limit';
import { RedisThrottlerStorage } from './redis-throttler-storage';

/** Dueño de la conexión a Redis (o del almacén en memoria) del límite por IP. */
@Injectable()
export class RateLimitStorage implements OnApplicationShutdown {
  private readonly logger = new Logger(RateLimitStorage.name);
  private readonly redis: Redis | null;
  readonly storage: ThrottlerStorage;

  constructor(config: AppConfig) {
    const { redisUrl, enabled } = config.rateLimit;
    if (redisUrl === null) {
      this.redis = null;
      this.storage = new ThrottlerStorageService();
      if (enabled && config.isProduction) {
        this.logger.warn('Límite por IP en memoria (sin REDIS_URL): cada instancia cuenta por su lado');
      }
      return;
    }
    this.redis = new Redis(redisUrl, {
      // Una petición espera a Redis como mucho 1 s (también en el arranque en frío); si no, pasa.
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 1_000,
    });
    this.redis.on('error', (error: Error) => this.logger.warn(`Redis del límite por IP: ${error.message}`));
    this.storage = new RedisThrottlerStorage(this.redis);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.redis !== null) await this.redis.quit().catch(() => undefined);
    if (this.storage instanceof ThrottlerStorageService) this.storage.onApplicationShutdown();
  }
}

@Module({ providers: [RateLimitStorage], exports: [RateLimitStorage] })
class RateLimitStorageModule {}

/**
 * Límite por IP (`@RateLimit` en cada endpoint sensible). Un solo throttler; los límites van por
 * ruta. Se salta si está apagado (`RATE_LIMIT_ENABLED=false`) o la IP está en `RATE_LIMIT_ALLOWLIST`.
 */
@Global()
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [RateLimitStorageModule],
      inject: [AppConfig, RateLimitStorage],
      useFactory: (config: AppConfig, { storage }: RateLimitStorage) => ({
        throttlers: [{ name: RATE_LIMIT_THROTTLER, limit: 60, ttl: 60_000 }],
        storage,
        skipIf: (context) => {
          if (!config.rateLimit.enabled) return true;
          const ip = clientIpOf(context.switchToHttp().getRequest<Request>());
          return ip !== null && config.rateLimit.allowlist.includes(ip);
        },
      }),
    }),
  ],
  providers: [RateLimitGuard],
  exports: [RateLimitGuard],
})
export class RateLimitModule {}
