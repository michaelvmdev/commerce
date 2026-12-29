import { DetailList } from '@/components/detail-list';
import { formatMoney, formatPercent } from '@/lib/format';
import { type SendStats, engagement } from './marketing';

/** Métricas de envío con las tasas y las ventas atribuidas. */
export function SendStatsList({ stats }: { readonly stats: SendStats }) {
  const rates = engagement(stats);
  return (
    <DetailList
      columns={4}
      items={[
        ['Enviados', stats.sent],
        ['Entregados', stats.delivered],
        ['Apertura', formatPercent(rates.openRate)],
        ['Clics', formatPercent(rates.clickRate)],
        ['Rebotes', stats.bounced],
        ['Spam', stats.complained],
        ['Suprimidos', stats.suppressed],
        ['Fallidos', stats.failed],
        ['Pedidos atribuidos', stats.attributedOrders],
        ['Ventas atribuidas', formatMoney(stats.attributedRevenueCents)],
      ]}
    />
  );
}
