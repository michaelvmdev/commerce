import { Download } from 'lucide-react';
import { Button } from '@commerce/ui/components/button';

/** Descarga por el BFF (GET con la cookie de sesión): CSV, TXT del PLE, adjuntos. */
export function DownloadLink({
  api,
  path,
  label,
}: {
  readonly api: 'erp' | 'store';
  readonly path: string;
  readonly label: string;
}) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={`/api/${api}${path}`} download>
        <Download className="size-4" aria-hidden />
        {label}
      </a>
    </Button>
  );
}
