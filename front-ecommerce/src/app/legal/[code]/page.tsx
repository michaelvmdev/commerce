import type { Metadata } from 'next';
import { legalText } from '@/features/content/content';
import { LegalDocument } from '@/features/content/components/legal-document';
import { plainText } from '@/lib/markdown';

type Props = { readonly params: Promise<{ code: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const document = await legalText((await params).code);
  return {
    title: document.title,
    description: plainText(document.body),
    alternates: { canonical: `/legal/${document.code}` },
  };
}

export default async function LegalPage({ params }: Props) {
  return <LegalDocument document={await legalText((await params).code)} current />;
}
