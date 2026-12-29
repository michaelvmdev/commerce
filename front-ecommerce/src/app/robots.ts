import type { MetadataRoute } from 'next';
import { serverEnv } from '@/lib/server/env';

export default function robots(): MetadataRoute.Robots {
  const site = serverEnv().SITE_URL;
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        // Lo personal, el carrito y el pago no se indexan.
        disallow: [
          '/api/',
          '/cuenta',
          '/carrito',
          '/checkout',
          '/pedido/',
          '/ingresar',
          '/registro',
          '/encuesta',
          '/baja',
          '/ayuda/consultas/',
        ],
      },
    ],
    sitemap: `${site}/sitemap.xml`,
  };
}
