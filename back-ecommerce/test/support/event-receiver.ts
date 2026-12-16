import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';

export interface ReceivedRequest {
  readonly headers: Record<string, string | undefined>;
  readonly body: string;
}

/**
 * Receptor HTTP de prueba que hace de endpoint de eventos de back-erp: guarda lo
 * recibido y responde con el estado que indique la prueba.
 */
export async function startEventReceiver() {
  const received: ReceivedRequest[] = [];
  let status = 200;
  let reply: unknown;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        headers: Object.fromEntries(
          Object.entries(req.headers).map(([key, value]) => [
            key,
            Array.isArray(value) ? value.join(',') : value,
          ]),
        ),
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(reply === undefined ? { status } : reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/api/v1/integration/ecommerce-events`),
    received,
    /** Estado (y cuerpo opcional; sin cuerpo responde `{ status }`) de las próximas respuestas. */
    respondWith(next: number, body?: unknown): void {
      status = next;
      reply = body;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
