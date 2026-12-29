import { proxyFeed } from '@/features/feeds/proxy';

/** Feed del catálogo publicado (back-ecommerce, «Feeds de productos»), servido desde la tienda. */
export function GET(): Promise<Response> {
  return proxyFeed('google.xml');
}
