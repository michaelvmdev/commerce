import { Logger } from '@nestjs/common';
import { FIXED_WINDOW_SCRIPT, RedisThrottlerStorage, type RedisEvaluator } from './redis-throttler-storage';

function redisReplying(reply: unknown): RedisEvaluator & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    eval: async (...args: unknown[]) => {
      calls.push(args);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

describe('RedisThrottlerStorage', () => {
  it('ejecuta el script con el contador y el bloqueo de la clave', async () => {
    const redis = redisReplying([3, 59_100, 0]);
    const record = await new RedisThrottlerStorage(redis).increment('abc', 60_000, 10, 60_000, 'default');
    expect(redis.calls[0]).toEqual([
      FIXED_WINDOW_SCRIPT,
      2,
      'rl:default:abc',
      'rl:default:abc:block',
      60_000,
      10,
      60_000,
    ]);
    expect(record).toEqual({ totalHits: 3, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
  });

  it('informa el bloqueo con los segundos que faltan', async () => {
    const record = await new RedisThrottlerStorage(redisReplying([11, 30_000, 599_001])).increment(
      'abc',
      600_000,
      10,
      600_000,
      'default',
    );
    expect(record).toEqual({ totalHits: 11, timeToExpire: 30, isBlocked: true, timeToBlockExpire: 600 });
  });

  it('sin bloqueo configurado, pasar el límite bloquea hasta que reinicia la ventana', async () => {
    const storage = new RedisThrottlerStorage(redisReplying([6, 4_500, 0]), 'x');
    expect(await storage.increment('k', 5_000, 5, 0, 'default')).toEqual({
      totalHits: 6,
      timeToExpire: 5,
      isBlocked: true,
      timeToBlockExpire: 5,
    });
  });

  it('si Redis falla deja pasar y lo avisa en el log', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const record = await new RedisThrottlerStorage(redisReplying(new Error('ECONNREFUSED'))).increment(
      'abc',
      60_000,
      10,
      60_000,
      'default',
    );
    expect(record).toEqual({ totalHits: 0, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    warn.mockRestore();
  });
});
