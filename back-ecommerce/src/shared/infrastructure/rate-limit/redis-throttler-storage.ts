import { Logger } from '@nestjs/common';
import { type ThrottlerStorage } from '@nestjs/throttler';

/** Lo único que se usa del cliente Redis (ioredis): un script Lua atómico. */
export interface RedisEvaluator {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * Ventana fija con bloqueo, atómica en Redis:
 * KEYS[1] = contador, KEYS[2] = bloqueo; ARGV = ventana (ms), límite, bloqueo (ms).
 * Mientras dura el bloqueo no suma golpes. Devuelve {golpes, ms para reiniciar, ms de bloqueo}.
 */
export const FIXED_WINDOW_SCRIPT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then
  return {tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1]), blocked}
end
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) and tonumber(ARGV[3]) > 0 then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  return {hits, ttl, tonumber(ARGV[3])}
end
return {hits, ttl, 0}
`;

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

const seconds = (ms: number): number => Math.max(0, Math.ceil(ms / 1000));

/**
 * Contadores del límite por IP en Redis (Upstash en Vercel), compartidos por todas las
 * instancias. Si Redis falla se **deja pasar** (y se avisa en el log): un Redis caído no debe
 * impedir que los clientes inicien sesión o paguen.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);

  constructor(
    private readonly redis: RedisEvaluator,
    private readonly prefix = 'rl',
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const base = `${this.prefix}:${throttlerName}:${key}`;
    try {
      const reply = await this.redis.eval(
        FIXED_WINDOW_SCRIPT,
        2,
        base,
        `${base}:block`,
        ttl,
        limit,
        blockDuration,
      );
      const [hits, ttlMs, blockMs] = (reply as unknown[]).map(Number) as [number, number, number];
      const noBlockOverLimit = blockDuration <= 0 && hits > limit;
      const isBlocked = blockMs > 0 || noBlockOverLimit;
      return {
        totalHits: hits,
        timeToExpire: seconds(ttlMs),
        isBlocked,
        timeToBlockExpire: blockMs > 0 ? seconds(blockMs) : noBlockOverLimit ? seconds(ttlMs) : 0,
      };
    } catch (error) {
      this.logger.warn(`Límite por IP sin Redis (se deja pasar): ${(error as Error).message}`);
      return { totalHits: 0, timeToExpire: seconds(ttl), isBlocked: false, timeToBlockExpire: 0 };
    }
  }
}
