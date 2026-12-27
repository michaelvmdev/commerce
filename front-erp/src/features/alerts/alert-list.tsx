import { AlertTriangle, CircleAlert, Info, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@commerce/ui/components/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@commerce/ui/components/card';
import { cn } from '@commerce/ui/lib/utils';
import { formatDateTime } from '@/lib/format';
import { SEVERITY_LABELS, SYSTEM_LABELS, type StaffAlert, alertHref } from './alerts';

const SEVERITY_STYLE: Record<StaffAlert['severity'], { icon: LucideIcon; className: string }> = {
  critical: { icon: CircleAlert, className: 'text-destructive' },
  warning: { icon: AlertTriangle, className: 'text-warning' },
  info: { icon: Info, className: 'text-muted-foreground' },
};

export function AlertList({ alerts }: { readonly alerts: readonly StaffAlert[] }) {
  if (alerts.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-muted-foreground">
          No tienes avisos pendientes. 🎉
        </CardContent>
      </Card>
    );
  }
  return (
    <ul className="grid gap-3 lg:grid-cols-2" aria-label="Avisos">
      {alerts.map((alert) => {
        const style = SEVERITY_STYLE[alert.severity];
        const Icon = style.icon;
        const href = alertHref(alert);
        return (
          <li key={`${alert.system}:${alert.code}`}>
            <Card className="h-full gap-3 py-4">
              <CardHeader className="px-4">
                <CardTitle className="flex items-start gap-2 text-base">
                  <Icon className={cn('mt-0.5 size-4 shrink-0', style.className)} aria-hidden />
                  <span className="flex-1">{alert.title}</span>
                  <span className="text-xl font-semibold tabular-nums">{alert.count}</span>
                </CardTitle>
                <div className="flex flex-wrap gap-1.5 pl-6">
                  <Badge
                    variant={
                      alert.severity === 'critical'
                        ? 'destructive'
                        : alert.severity === 'warning'
                          ? 'warning'
                          : 'secondary'
                    }
                  >
                    {SEVERITY_LABELS[alert.severity]}
                  </Badge>
                  <Badge variant="outline">{SYSTEM_LABELS[alert.system]}</Badge>
                  {alert.oldestAt !== null && (
                    <span className="text-xs text-muted-foreground">
                      Desde {formatDateTime(alert.oldestAt)}
                    </span>
                  )}
                </div>
              </CardHeader>
              {alert.items.length > 0 && (
                <CardContent className="px-4 pl-10">
                  <ul className="grid gap-1 text-sm">
                    {alert.items.map((item) => (
                      <li key={item.id} className="flex justify-between gap-2">
                        <span className="truncate">{item.label}</span>
                        {item.at !== null && (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {formatDateTime(item.at)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {href !== null && (
                    <Link href={href} className="mt-2 inline-block text-sm font-medium hover:underline">
                      Atender →
                    </Link>
                  )}
                </CardContent>
              )}
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
