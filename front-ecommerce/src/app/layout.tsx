import type { Metadata, Viewport } from 'next';
import { type ReactNode } from 'react';
import { Toaster } from '@commerce/ui/components/sonner';
import { storeName, storeSettings } from '@/features/content/content';
import { SiteFooter } from '@/features/layout/site-footer';
import { SiteHeader } from '@/features/layout/site-header';
import { serverEnv } from '@/lib/server/env';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const settings = await storeSettings();
  const name = storeName(settings);
  return {
    metadataBase: new URL(serverEnv().SITE_URL),
    title: {
      default: settings.store_profile?.tagline ? `${name} · ${settings.store_profile.tagline}` : name,
      template: `%s · ${name}`,
    },
    description: settings.store_profile?.tagline ?? undefined,
    applicationName: name,
    openGraph: { siteName: name, locale: 'es_PE', type: 'website' },
    formatDetection: { telephone: false },
  };
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="es-PE">
      <body className="flex min-h-screen flex-col bg-background font-sans text-foreground antialiased">
        <SiteHeader />
        <main id="contenido" className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">
          {children}
        </main>
        <SiteFooter />
        <Toaster position="top-center" richColors closeButton />
      </body>
    </html>
  );
}
