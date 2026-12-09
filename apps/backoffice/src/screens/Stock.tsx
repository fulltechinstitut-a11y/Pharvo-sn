import { MOVEMENT_RULES, MOVEMENT_TYPES } from '@pharvo/domain';
import { useState } from 'react';
import { get } from '../api';
import type { Movement, StockOverview } from '../types';
import {
  Card,
  ErrorBox,
  formatDate,
  formatDay,
  inputClass,
  PageHeader,
  Table,
  useResource,
} from '../ui';
import { ExpiryBadge, movementLabel, SignedQty, StatTile } from './stock-ui';

/** Stock : alertes (stock bas, péremptions) et journal des mouvements typés. */
export function StockScreen() {
  const overview = useResource(() => get<StockOverview>('/stock/overview'));
  const [type, setType] = useState('');
  const movements = useResource(
    () => get<Movement[]>(`/stock/movements?limit=200${type ? `&type=${type}` : ''}`),
    [type],
  );
  const o = overview.data;
  const list = movements.data ?? [];

  return (
    <>
      <PageHeader
        title="Stock et alertes"
        subtitle="Chaque entrée ou sortie est un mouvement daté, signé par son auteur et rattaché au journal. Aucun solde ne se corrige à la main."
      />
      <ErrorBox error={overview.error} />
      {o && (
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <StatTile label="Produits actifs" value={o.activeProducts} />
          <StatTile
            label="Sous le stock minimum"
            value={o.lowStockProducts}
            tone={o.lowStockProducts > 0 ? 'amber' : 'slate'}
          />
          <StatTile
            label="Au-dessus du stock maximum"
            value={o.overStockProducts}
            tone={o.overStockProducts > 0 ? 'amber' : 'slate'}
            hint="surstock"
          />
          <StatTile
            label="Lots bientôt périmés"
            value={o.expiringLots}
            tone={o.expiringLots > 0 ? 'amber' : 'slate'}
            hint={`dans les ${o.warningDays} jours`}
          />
          <StatTile
            label="Lots périmés en stock"
            value={o.expiredLots}
            tone={o.expiredLots > 0 ? 'red' : 'slate'}
            hint="à retirer des rayons"
          />
        </div>
      )}

      {o && o.alertLots.length > 0 && (
        <>
          <h2 className="mb-2 font-semibold">Lots à surveiller</h2>
          <Card className="mb-6">
            <ul className="divide-y divide-slate-100">
              {o.alertLots.map((l) => (
                <li
                  key={l.lotId}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-medium">{l.productName}</div>
                    <div className="text-xs text-slate-500">
                      Lot <span className="font-mono">{l.lotNumber}</span> · exp.{' '}
                      {formatDay(l.expiresOn)} · qté {l.quantity}
                    </div>
                  </div>
                  <ExpiryBadge status={l.expiry} expiresOn={l.expiresOn} />
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Mouvements</h2>
        <select
          className={`${inputClass} w-full sm:w-64`}
          aria-label="Type de mouvement"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="">Tous les types</option>
          {MOVEMENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {MOVEMENT_RULES[t].label}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={movements.error} />

      <div className="space-y-2 md:hidden">
        {movements.data && list.length === 0 && (
          <p className="py-8 text-center text-sm text-slate-500">Aucun mouvement</p>
        )}
        {list.map((m) => (
          <div
            key={m.id}
            className="rounded-lg bg-white p-3 text-sm shadow-sm ring-1 ring-slate-200"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium">{m.productName}</div>
                <div className="text-xs text-slate-500">
                  {movementLabel(m.type)} · lot <span className="font-mono">{m.lotNumber}</span>
                </div>
              </div>
              <SignedQty value={m.quantity} />
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {formatDate(m.at)} · {m.authorName}
            </div>
            {m.reason && <div className="mt-1 text-xs italic text-slate-500">« {m.reason} »</div>}
          </div>
        ))}
      </div>

      <Card className="hidden md:block">
        <Table
          head={['Date', 'Type', 'Produit', 'Lot', 'Quantité', 'Auteur et motif']}
          empty={movements.data ? 'Aucun mouvement' : 'Chargement…'}
        >
          {list.map((m) => (
            <tr key={m.id}>
              <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                {formatDate(m.at)}
              </td>
              <td className="px-4 py-3">{movementLabel(m.type)}</td>
              <td className="px-4 py-3 font-medium">{m.productName}</td>
              <td className="px-4 py-3 font-mono text-xs">{m.lotNumber}</td>
              <td className="px-4 py-3">
                <SignedQty value={m.quantity} />
              </td>
              <td className="px-4 py-3 text-xs">
                <div>{m.authorName}</div>
                {m.reason && <div className="italic text-slate-500">« {m.reason} »</div>}
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
