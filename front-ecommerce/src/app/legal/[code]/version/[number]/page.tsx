import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { legalText } from '@/features/content/content';
import { LegalDocument } from '@/features/content/components/legal-document';

type Props = { readonly params: Promise<{ code: string; number: string }> };

async function load(params: Props['params']) {
  const { code, number } = await params;
  return legalText(code, /^\d{1,6}$/.test(number) ? Number(number) : 0);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const document = await load(params);
  return {
    title: `${document.title} (versión ${document.versionNumber})`,
    alternates: { canonical: `/legal/${document.code}` },
    robots: { index: false },
  };
}

export default async function LegalVersionPage({ params }: Props) {
  const document = await load(params);
  const current = await legalText(document.code);
  // La versión vigente tiene su propia URL (la canónica).
  if (current.versionNumber === document.versionNumber) redirect(`/legal/${document.code}`);
  return <LegalDocument document={document} current={false} />;
}
