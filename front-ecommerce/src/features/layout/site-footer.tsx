import { BookOpenText } from 'lucide-react';
import Link from 'next/link';
import { LEGAL_LINKS, storeMenu, storeName, storeSettings } from '@/features/content/content';
import { toNavItems } from './nav';

const SOCIAL = [
  ['facebook', 'Facebook'],
  ['instagram', 'Instagram'],
  ['tiktok', 'TikTok'],
  ['youtube', 'YouTube'],
] as const;

export async function SiteFooter() {
  const [settings, menu] = await Promise.all([storeSettings(), storeMenu('footer')]);
  const groups = toNavItems(menu);
  const legal = settings.legal_identity;
  const contact = settings.contact;
  return (
    <footer className="mt-16 border-t bg-muted/40">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:grid-cols-2 lg:grid-cols-4">
        {groups.map((group) => (
          <div key={group.label}>
            <h2 className="mb-3 text-sm font-semibold">{group.label}</h2>
            <ul className="space-y-2 text-sm text-muted-foreground">
              {(group.children.length > 0 ? group.children : [group]).map((item) =>
                item.href === null ? null : (
                  <li key={item.label}>
                    <Link href={item.href} className="hover:text-foreground hover:underline">
                      {item.label}
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </div>
        ))}
        <div>
          <h2 className="mb-3 text-sm font-semibold">Ayuda</h2>
          <ul className="space-y-2 text-sm text-muted-foreground">
            <li>
              <Link href="/ayuda" className="hover:text-foreground hover:underline">
                Atención al cliente
              </Link>
            </li>
            <li>
              <Link href="/seguimiento" className="hover:text-foreground hover:underline">
                Seguimiento de pedido
              </Link>
            </li>
            <li>
              <Link href="/promociones" className="hover:text-foreground hover:underline">
                Promociones
              </Link>
            </li>
            {LEGAL_LINKS.map((link) => (
              <li key={link.code}>
                <Link href={`/legal/${link.code}`} className="hover:text-foreground hover:underline">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="mb-3 text-sm font-semibold">Contacto</h2>
          <ul className="space-y-2 text-sm text-muted-foreground">
            {contact?.email && (
              <li>
                <a href={`mailto:${contact.email}`} className="hover:text-foreground hover:underline">
                  {contact.email}
                </a>
              </li>
            )}
            {contact?.phone && <li>Teléfono: {contact.phone}</li>}
            {contact?.whatsapp && <li>WhatsApp: {contact.whatsapp}</li>}
            {contact?.hours && <li>{contact.hours}</li>}
            {SOCIAL.map(([key, label]) => {
              const url = settings.social?.[key];
              return url ? (
                <li key={key}>
                  <a href={url} rel="noopener noreferrer" className="hover:text-foreground hover:underline">
                    {label}
                  </a>
                </li>
              ) : null;
            })}
          </ul>
          <Link
            href="/libro-de-reclamaciones"
            className="mt-4 inline-flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm font-medium hover:bg-accent"
          >
            <BookOpenText className="size-5" aria-hidden />
            Libro de Reclamaciones
          </Link>
        </div>
      </div>
      <div className="border-t">
        <div className="mx-auto max-w-7xl px-4 py-4 text-xs text-muted-foreground">
          <p>
            © {new Date().getFullYear()} {legal?.legalName ?? storeName(settings)}
            {legal?.ruc ? ` · RUC ${legal.ruc}` : ''}
            {legal?.fiscalAddress ? ` · ${legal.fiscalAddress}` : ''}
          </p>
          <p className="mt-1">Precios en soles (S/) con IGV incluido.</p>
        </div>
      </div>
    </footer>
  );
}
