import Link from 'next/link';
import { type StoreLegalVersion } from '@/features/content/types';
import { formatDate } from '@/lib/format';
import { Markdown } from '@/lib/markdown';

/** Texto legal con su versión y vigencia (Ley 29733: el cliente puede ver lo que aceptó). */
export function LegalDocument({
  document,
  current,
}: {
  readonly document: StoreLegalVersion;
  readonly current: boolean;
}) {
  return (
    <article className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-semibold">{document.title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Versión {document.versionNumber} · vigente desde el {formatDate(document.effectiveFrom)}
      </p>
      {!current && (
        <p role="note" className="mt-4 rounded-md border bg-muted p-3 text-sm">
          Estás viendo una versión anterior.{' '}
          <Link href={`/legal/${document.code}`} className="underline">
            Ver la versión vigente
          </Link>
          .
        </p>
      )}
      {current && document.upcoming !== null && (
        <p role="note" className="mt-4 rounded-md border bg-muted p-3 text-sm">
          Una nueva versión ({document.upcoming.versionNumber}) entrará en vigencia el{' '}
          {formatDate(document.upcoming.effectiveFrom)}.
        </p>
      )}
      <Markdown source={document.body} className="mt-6 space-y-3 leading-relaxed" />
      {document.versionNumber > 1 && (
        <nav aria-label="Versiones anteriores" className="mt-10 border-t pt-4 text-sm">
          <h2 className="font-medium">Versiones anteriores</h2>
          <ul className="mt-2 flex flex-wrap gap-3">
            {Array.from(
              { length: document.versionNumber - 1 },
              (_, index) => document.versionNumber - 1 - index,
            ).map((number) => (
              <li key={number}>
                <Link href={`/legal/${document.code}/version/${number}`} className="underline">
                  Versión {number}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </article>
  );
}
