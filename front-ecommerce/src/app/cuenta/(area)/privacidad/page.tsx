import type { Metadata } from 'next';
import Link from 'next/link';
import { PrivacyPanel } from '@/features/account/components/privacy-panel';

export const metadata: Metadata = { title: 'Privacidad y datos', robots: { index: false } };

export default function PrivacyPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Privacidad y datos</h1>
      <p className="text-sm text-muted-foreground">
        Tus derechos según la Ley N.º 29733 y nuestra{' '}
        <Link href="/legal/privacy" className="underline">
          política de privacidad
        </Link>
        . Tus datos de contacto se corrigen en «Mis datos» y tus consentimientos en «Preferencias».
      </p>
      <PrivacyPanel />
    </div>
  );
}
