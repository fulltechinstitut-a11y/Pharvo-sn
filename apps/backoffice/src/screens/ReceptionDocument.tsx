import { get } from '../api';
import type { ReceptionDetail, Supplier } from '../types';
import { Button, Card, formatDate, formatDay, formatXof, Notice, useResource } from '../ui';

export type ReceptionDocumentKind = 'delivery' | 'invoice';

/** Boutons d'une réception enregistrée ; rien sur une réception annulée. */
export function ReceptionDocumentButtons({
  onOpen,
}: {
  onOpen: (kind: ReceptionDocumentKind) => void;
}) {
  return (
    <>
      <Button variant="secondary" onClick={() => onOpen('delivery')}>
        Bordereau de livraison
      </Button>
      <Button variant="secondary" onClick={() => onOpen('invoice')}>
        Facture
      </Button>
    </>
  );
}

const cell = 'border border-slate-300 px-2 py-1.5';
const num = `${cell} text-right whitespace-nowrap`;

/**
 * Bordereau de livraison ou facture d'une réception, prêt à imprimer (ADR-0035). Les chiffres sont
 * ceux de la réception ; la facture compte les quantités acceptées, comme la valeur entrée.
 */
export function ReceptionDocument({
  r,
  kind,
  onBack,
}: {
  r: ReceptionDetail;
  kind: ReceptionDocumentKind;
  onBack: () => void;
}) {
  const suppliers = useResource(() => get<Supplier[]>('/suppliers'));
  const supplier = suppliers.data?.find((s) => s.id === r.supplierId);
  const invoice = kind === 'invoice';
  const lines = invoice ? r.lines.filter((l) => l.gaps.accepted > 0) : r.lines;
  const unpriced = invoice ? lines.filter((l) => l.purchasePriceXof === null).length : 0;
  const total = lines.reduce((n, l) => n + l.gaps.accepted * (l.purchasePriceXof ?? 0), 0);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Button variant="ghost" onClick={onBack}>
          ← Retour à la réception
        </Button>
        <Button onClick={() => window.print()}>Imprimer ou enregistrer en PDF</Button>
      </div>
      <Card className="mx-auto max-w-4xl p-4 text-sm sm:p-8 print:max-w-none print:p-0 print:shadow-none print:ring-0">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold">
              {invoice ? 'Facture fournisseur' : 'Bordereau de livraison'}
            </h1>
            <p>
              N° <span className="font-mono">{r.deliveryRef}</span> du {formatDay(r.documentDate)}
            </p>
          </div>
          {r.status === 'draft' && (
            <span className="rounded border-2 border-amber-600 px-2 py-1 font-bold text-amber-700">
              PROVISOIRE : réception non validée
            </span>
          )}
        </div>
        <div className="mb-6 grid grid-cols-2 gap-4">
          <div className="min-w-0 break-words">
            <div className="text-xs text-slate-500">Fournisseur</div>
            <div className="font-semibold">{r.supplierName}</div>
            {supplier?.address && <div>{supplier.address}</div>}
            {supplier?.phone && <div>{supplier.phone}</div>}
            {supplier?.email && <div>{supplier.email}</div>}
          </div>
          <div className="min-w-0 break-words">
            <div className="text-xs text-slate-500">{invoice ? 'Facturé à' : 'Livré à'}</div>
            <div className="font-semibold">{r.pharmacyName}</div>
          </div>
        </div>
        {unpriced > 0 && (
          <div className="mb-4">
            <Notice>
              {unpriced} produit(s) sans prix d’achat : le total est incomplet.
              {r.status === 'draft' ? ' Ajoutez les prix dans la réception.' : ''}
            </Notice>
          </div>
        )}
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="bg-slate-100">
                <th className={cell}>Produit</th>
                <th className={cell}>Lot et péremption</th>
                {invoice ? (
                  <>
                    <th className={num}>Quantité</th>
                    <th className={num}>Prix unitaire</th>
                    <th className={num}>Montant</th>
                  </>
                ) : (
                  <>
                    <th className={num}>Attendu</th>
                    <th className={num}>Reçu</th>
                    <th className={num}>Abîmé</th>
                    <th className={num}>Accepté</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="break-inside-avoid">
                  <td className={cell}>
                    {l.productName}
                    {l.productPresentation && (
                      <div className="text-xs text-slate-500">{l.productPresentation}</div>
                    )}
                  </td>
                  <td className={cell}>
                    {l.lotNumber ? `${l.lotNumber} · ${formatDay(l.expiresOn)}` : '—'}
                  </td>
                  {invoice ? (
                    <>
                      <td className={num}>{l.gaps.accepted}</td>
                      <td className={num}>{formatXof(l.purchasePriceXof)}</td>
                      <td className={num}>
                        {l.purchasePriceXof === null
                          ? '—'
                          : formatXof(l.gaps.accepted * l.purchasePriceXof)}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className={num}>{l.expectedQty}</td>
                      <td className={num}>{l.receivedQty}</td>
                      <td className={num}>{l.damagedQty}</td>
                      <td className={num}>{l.gaps.accepted}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot className="font-bold">
              {invoice ? (
                <tr>
                  <td className={cell} colSpan={4}>
                    {unpriced ? 'Total partiel' : 'Total'}
                  </td>
                  <td className={num} aria-label="Total de la facture">
                    {formatXof(total)}
                  </td>
                </tr>
              ) : (
                <tr>
                  <td className={cell} colSpan={2}>
                    Total
                  </td>
                  <td className={num}>{r.totals.expected}</td>
                  <td className={num}>{r.totals.received}</td>
                  <td className={num}>{r.totals.damaged}</td>
                  <td className={num}>{r.totals.accepted}</td>
                </tr>
              )}
            </tfoot>
          </table>
        </div>
        {r.notes && <p className="mt-4">Remarque : {r.notes}</p>}
        <div className="mt-8 grid grid-cols-2 gap-6 break-inside-avoid">
          <div className="h-24 border-t border-slate-400 pt-1">Signature du fournisseur</div>
          <div className="h-24 border-t border-slate-400 pt-1">Signature de la pharmacie</div>
        </div>
        <p className="text-xs text-slate-500">
          Saisie par {r.createdByName}
          {r.validatedAt
            ? `, validée par ${r.validatedByName} le ${formatDate(r.validatedAt)}`
            : ''}
          .
          {invoice &&
            ' Document établi par la pharmacie d’après la réception ; il ne remplace pas la facture originale du fournisseur.'}
        </p>
      </Card>
    </>
  );
}
