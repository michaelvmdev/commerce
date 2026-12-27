import type { Metadata } from 'next';
import { type ReactNode } from 'react';
import { Toaster } from '@commerce/ui/components/sonner';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Backoffice', template: '%s · Backoffice' },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="es-PE">
      <body className="min-h-screen bg-background font-sans text-foreground antialiased">
        <Providers>{children}</Providers>
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
