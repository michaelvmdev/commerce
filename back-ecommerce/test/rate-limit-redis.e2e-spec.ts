import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { Redis } from 'ioredis';
import { RedisThrottlerStorage } from '../src/shared/infrastructure/rate-limit/redis-throttler-storage';

/** El script Lua del límite por IP contra un Redis 7 real (Upstash habla el mismo protocolo). */
describe('Límite por IP en Redis (e2e con Redis real)', () => {
  let container: StartedTestContainer;
  let redis: Redis;
  let storage: RedisThrottlerStorage;

  beforeAll(async () => {
    container = await new GenericContainer('redis:7-alpine').withExposedPorts(6379).start();
    redis = new Redis(container.getMappedPort(6379), container.getHost());
    storage = new RedisThrottlerStorage(redis, 'test');
  });

  afterAll(async () => {
    await redis?.quit();
    await container?.stop();
  });

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('cuenta en una ventana fija, bloquea al pasar el límite y no suma mientras bloquea', async () => {
    for (let hit = 1; hit <= 3; hit += 1) {
      const record = await storage.increment('ip-1', 60_000, 3, 1_500, 'default');
      expect(record).toMatchObject({ totalHits: hit, isBlocked: false, timeToBlockExpire: 0 });
      expect(record.timeToExpire).toBeGreaterThan(55);
    }
    const blocked = await storage.increment('ip-1', 60_000, 3, 1_500, 'default');
    expect(blocked).toMatchObject({ totalHits: 4, isBlocked: true, timeToBlockExpire: 2 });
    expect(await storage.increment('ip-1', 60_000, 3, 1_500, 'default')).toMatchObject({
      totalHits: 4,
      isBlocked: true,
    });
    // Otra IP (otra clave) no se ve afectada.
    expect(await storage.increment('ip-2', 60_000, 3, 1_500, 'default')).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
    expect(await redis.pttl('test:default:ip-1')).toBeGreaterThan(55_000);

    await sleep(1_600);
    // Terminó el bloqueo: la ventana sigue y el siguiente golpe vuelve a bloquear.
    expect(await storage.increment('ip-1', 60_000, 3, 1_500, 'default')).toMatchObject({
      totalHits: 5,
      isBlocked: true,
    });
  });

  it('la ventana vence sola y el contador vuelve a empezar', async () => {
    expect(await storage.increment('ip-3', 800, 1, 0, 'default')).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
    expect(await storage.increment('ip-3', 800, 1, 0, 'default')).toMatchObject({
      totalHits: 2,
      isBlocked: true,
    });
    await sleep(900);
    expect(await storage.increment('ip-3', 800, 1, 0, 'default')).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
  });
});
