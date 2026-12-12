import {
  checkPayments,
  DEFAULT_PRICING_SETTINGS,
  discountAmount,
  discountExceedsThresholds,
  OTHER_REASON,
  type DiscountKind,
  type PricingSettings,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  PAYMENT_REFERENCE_REQUIRED,
  saleTotal,
  SETTLEMENT_METHODS,
  exceedsLimit,
  offlineSaleProblem,
  type PaymentMethod,
} from '@pharvo/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, get, post } from './api';
import { CustomerCard, CustomerPicker, type Customer } from './Customers';
import {
  byBarcodeLocal,
  cachedGet,
  consumeLocalStock,
  isNetworkError,
  searchLocal,
} from './offline/cache';
import { queueSale } from './offline/outbox';
import { Button, ErrorBox, errorMessage, inputClass } from './ui';

/** Produit tel que renvoyé par le catalogue (champs utiles à la caisse). */
export interface SellableProduct {
  id: string;
  name: string;
  presentation: string | null;
  salePriceXof: number;
  regulatory: { prescriptionRequired: boolean };
  barcodes: string[];
  stock: { usable: number };
}

export interface SaleView {
  id: string;
  saleNo: number;
  /** Vente faite hors-ligne : numéro provisoire sur ce poste, en attente d'envoi (ADR-0023). */
  provisionalNo?: number;
  pharmacyName: string;
  createdAt: string;
  createdByName: string;
  deviceName: string;
  totalXof: number;
  cashTenderedXof: number | null;
  changeXof: number;
  prescriptionRef: string | null;
  prescriptionValidatedByName: string | null;
  customerName: string | null;
  creditApprovedByName: string | null;
  discount?: {
    kind: DiscountKind;
    value: number;
    grossXof: number;
    amountXof: number;
    reason: string;
    approvedByName: string | null;
  } | null;
  lines: {
    lineNo: number;
    productName: string;
    quantity: number;
    unitPriceXof: number;
    lineTotalXof: number;
    prescriptionRequired: boolean;
  }[];
  payments: { method: PaymentMethod; amountXof: number; reference: string | null }[];
}

interface CartLine {
  product: SellableProduct;
  quantity: number;
}

const fmt = (n: number) => `${new Intl.NumberFormat('fr-FR').format(n)} F`;
const toInt = (v: string) => {
  const n = Number(v.replace(/\s/g, ''));
  return v.trim() === '' || !Number.isSafeInteger(n) || n < 0 ? null : n;
};
const newId = () => crypto.randomUUID();

/**
 * Écran de vente au comptoir (S6a) : recherche ou scan, panier, encaissement, ticket.
 * onSold : la vente est enregistrée (mise à jour du fonds de caisse). onSessionLost : la session
 * de caisse n'est plus ouverte (fermée ailleurs) : retour à l'ouverture de caisse.
 * canCredit : la personne peut laisser une part à crédit à un client (S6b-1).
 * canDiscount : la personne peut accorder une remise exceptionnelle (ADR-0019).
 */
export function SaleScreen({
  onSold,
  onSessionLost,
  canCredit = false,
  canDiscount = false,
  seller,
}: {
  onSold?: (sale: SaleView) => void;
  onSessionLost?: () => void;
  canCredit?: boolean;
  canDiscount?: boolean;
  /** Personne qui vend : une vente hors-ligne est envoyée plus tard en son nom. */
  seller?: { id: string; fullName: string };
} = {}) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [step, setStep] = useState<'cart' | 'pay'>('cart');
  const [done, setDone] = useState<SaleView | null>(null);

  const add = (product: SellableProduct) =>
    setCart((c) => {
      const i = c.findIndex((l) => l.product.id === product.id);
      if (i < 0) return [...c, { product, quantity: 1 }];
      return c.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l));
    });
  const setQty = (id: string, quantity: number) =>
    setCart((c) =>
      quantity <= 0
        ? c.filter((l) => l.product.id !== id)
        : c.map((l) => (l.product.id === id ? { ...l, quantity } : l)),
    );

  const reset = () => {
    setCart([]);
    setStep('cart');
    setDone(null);
  };

  if (done) return <Receipt sale={done} onNext={reset} />;

  const total = saleTotal(
    cart.map((l) => ({ quantity: l.quantity, unitPriceXof: l.product.salePriceXof })),
  );

  return (
    <section className="w-full space-y-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6">
      {step === 'cart' ? (
        <>
          <ProductSearch onPick={add} />
          <Cart lines={cart} onQty={setQty} />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div>
              <div className="text-sm text-slate-500">Total à payer</div>
              <div className="text-3xl font-bold" aria-label="Total à payer">
                {fmt(total)}
              </div>
            </div>
            <Button
              className="w-full px-8 py-3 text-lg sm:w-auto"
              disabled={!cart.length}
              onClick={() => setStep('pay')}
            >
              Encaisser
            </Button>
          </div>
        </>
      ) : (
        <Payment
          lines={cart}
          total={total}
          onBack={() => setStep('cart')}
          onDone={(sale) => {
            setDone(sale);
            onSold?.(sale);
          }}
          onSessionLost={onSessionLost}
          canCredit={canCredit}
          canDiscount={canDiscount}
          seller={seller}
        />
      )}
    </section>
  );
}

function ProductSearch({ onPick }: { onPick: (p: SellableProduct) => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SellableProduct[]>([]);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      get<SellableProduct[]>(`/catalog/products?q=${encodeURIComponent(term)}&limit=8`)
        .catch((e: unknown) => {
          // Sans Internet : catalogue et stock gardés sur le poste.
          if (isNetworkError(e)) return searchLocal(term);
          throw e;
        })
        .then((r) => {
          setResults(r);
          setError(null);
        })
        .catch((e: unknown) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const pick = (p: SellableProduct) => {
    onPick(p);
    setQ('');
    setResults([]);
    input.current?.focus();
  };

  // Un lecteur de code-barres tape le code puis « Entrée ».
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const code = q.trim();
    if (!code) return;
    const exact = results.find((r) => r.barcodes.includes(code));
    if (exact) return pick(exact);
    if (!/^[A-Za-z0-9-]{4,32}$/.test(code)) {
      if (results.length === 1) pick(results[0]!);
      return;
    }
    try {
      pick(await get<SellableProduct>(`/catalog/barcodes/${encodeURIComponent(code)}`));
      setError(null);
    } catch (err) {
      if (isNetworkError(err)) {
        const local = await byBarcodeLocal(code);
        if (local) return pick(local);
        setError(`Aucun produit pour « ${code} » dans le catalogue gardé sur ce poste`);
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        if (results.length === 1) return pick(results[0]!);
        setError(`Aucun produit pour « ${code} »`);
      } else setError(errorMessage(err));
    }
  };

  return (
    <div className="relative">
      <form onSubmit={(e) => void submit(e)}>
        <label htmlFor="sale-search" className="mb-1 block text-sm font-medium text-slate-700">
          Produit
        </label>
        <input
          id="sale-search"
          ref={input}
          autoFocus
          autoComplete="off"
          className={inputClass}
          placeholder="Scanner un code-barres ou taper un nom"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </form>
      <ErrorBox error={error} />
      {results.length > 0 && (
        <ul className="absolute z-10 mt-1 max-h-80 w-full overflow-auto rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-pharvo-50 disabled:opacity-50"
                disabled={p.stock.usable <= 0}
                onClick={() => pick(p)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="block text-sm text-slate-500">
                    {p.presentation ? `${p.presentation} · ` : ''}
                    {p.stock.usable > 0 ? `${p.stock.usable} en stock` : 'Rupture'}
                  </span>
                </span>
                {p.regulatory.prescriptionRequired && <RxBadge />}
                <span className="font-semibold">{fmt(p.salePriceXof)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RxBadge() {
  return (
    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
      Ordonnance
    </span>
  );
}

function Cart({ lines, onQty }: { lines: CartLine[]; onQty: (id: string, q: number) => void }) {
  if (!lines.length) {
    return (
      <p className="rounded-xl border-2 border-dashed border-slate-200 p-8 text-center text-slate-500">
        Le panier est vide. Scannez ou cherchez un produit.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-slate-100" aria-label="Panier">
      {lines.map(({ product: p, quantity }) => {
        const over = quantity > p.stock.usable;
        return (
          <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 font-medium">
                <span className="truncate">{p.name}</span>
                {p.regulatory.prescriptionRequired && <RxBadge />}
              </div>
              <div className={`text-sm ${over ? 'text-red-700' : 'text-slate-500'}`}>
                {fmt(p.salePriceXof)} l’unité
                {over && ` · seulement ${p.stock.usable} en stock`}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="secondary"
                className="h-10 w-10 px-0"
                aria-label={`Retirer un ${p.name}`}
                onClick={() => onQty(p.id, quantity - 1)}
              >
                −
              </Button>
              <input
                aria-label={`Quantité ${p.name}`}
                inputMode="numeric"
                className="h-10 w-14 rounded-lg border border-slate-300 text-center"
                value={quantity}
                onChange={(e) => onQty(p.id, toInt(e.target.value) ?? 0)}
              />
              <Button
                variant="secondary"
                className="h-10 w-10 px-0"
                aria-label={`Ajouter un ${p.name}`}
                onClick={() => onQty(p.id, quantity + 1)}
              >
                +
              </Button>
            </div>
            <div className="w-28 text-right font-semibold">{fmt(quantity * p.salePriceXof)}</div>
          </li>
        );
      })}
    </ul>
  );
}

type Amounts = Record<PaymentMethod, string>;
const EMPTY: Amounts = { cash: '', wave: '', orange_money: '', card: '', credit: '' };

type Approver = { login: string; secret: string };

function Payment({
  lines,
  total: gross,
  onBack,
  onDone,
  onSessionLost,
  canCredit,
  canDiscount,
  seller,
}: {
  lines: CartLine[];
  total: number;
  onBack: () => void;
  onDone: (s: SaleView) => void;
  onSessionLost?: () => void;
  canCredit: boolean;
  canDiscount: boolean;
  seller?: { id: string; fullName: string };
}) {
  // Même identifiant à chaque nouvel essai : la vente n'est jamais enregistrée deux fois.
  const [clientSaleId] = useState(newId);
  // Remise exceptionnelle sur le total (ADR-0019).
  const [settings, setSettings] = useState<PricingSettings>(DEFAULT_PRICING_SETTINGS);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [discountKind, setDiscountKind] = useState<DiscountKind>('percent');
  const [discountValue, setDiscountValue] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [discountComment, setDiscountComment] = useState('');
  const [discountApprover, setDiscountApprover] = useState<Approver | null>(null);
  useEffect(() => {
    if (!canDiscount) return;
    void cachedGet<PricingSettings>('/pricing/settings', 'pricingSettings')
      .then((s) => {
        setSettings(s);
        setDiscountReason(s.discountReasons[0] ?? '');
      })
      .catch(() => setDiscountReason(DEFAULT_PRICING_SETTINGS.discountReasons[0]!));
  }, [canDiscount]);
  const value = toInt(discountValue);
  let discountXof = 0;
  let discountProblem: string | null = null;
  if (discountOpen && value) {
    try {
      discountXof = discountAmount(gross, discountKind, value);
      if (discountKind === 'percent' && value > 99) discountProblem = 'Au plus 99 %';
    } catch (e) {
      discountProblem = (e as Error).message;
    }
  }
  if (discountOpen && discountReason === OTHER_REASON && !discountComment.trim() && discountXof)
    discountProblem = 'Précisez le motif « Autre »';
  const discount =
    discountOpen && discountXof > 0 && !discountProblem
      ? {
          kind: discountKind,
          value: value!,
          reason: discountReason,
          ...(discountComment.trim() ? { comment: discountComment.trim() } : {}),
        }
      : null;
  const total = gross - (discount ? discountXof : 0);
  const discountNeedsApproval =
    discount !== null && discountExceedsThresholds(gross, discountXof, settings);
  const [amounts, setAmounts] = useState<Amounts>({ ...EMPTY, cash: String(total) });
  // Le montant à encaisser suit la remise tant qu'un seul moyen est saisi.
  useEffect(() => {
    setAmounts((a) => {
      const filled = (Object.keys(a) as PaymentMethod[]).filter((m) => a[m].trim() !== '');
      return filled.length === 1 ? { ...a, [filled[0]!]: String(total) } : a;
    });
  }, [total]);
  const [refs, setRefs] = useState<Amounts>(EMPTY);
  const [tendered, setTendered] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Validation demandée par l'API : ordonnance, crédit au-delà du plafond, remise au-delà du seuil.
  const [approval, setApproval] = useState<'rx' | 'credit' | 'discount' | null>(null);
  const [prescription, setPrescription] = useState<{
    reference: string | null;
    approver: Approver;
  } | null>(null);
  const [creditApprover, setCreditApprover] = useState<Approver | null>(null);
  const needsRx = lines.some((l) => l.product.regulatory.prescriptionRequired);
  const methods: readonly PaymentMethod[] = canCredit ? PAYMENT_METHODS : SETTLEMENT_METHODS;

  const payments = methods
    .filter((m) => (toInt(amounts[m]) ?? 0) > 0)
    .map((m) => ({
      method: m,
      amountXof: toInt(amounts[m])!,
      reference: refs[m].trim() || null,
    }));
  const tenderedXof = toInt(tendered);
  const check = checkPayments(total, payments, tenderedXof, customer?.id ?? null);
  const overLimit =
    customer !== null &&
    check.credit > 0 &&
    exceedsLimit(customer.creditLimitXof, customer.balanceXof, check.credit);

  const only = (m: PaymentMethod) => {
    setAmounts({ ...EMPTY, [m]: String(total) });
    if (m !== 'cash') setTendered('');
  };

  const submit = async (
    next: {
      prescription?: typeof prescription;
      creditApprover?: Approver | null;
      discountApprover?: Approver | null;
    } = {},
  ) => {
    const rx = next.prescription !== undefined ? next.prescription : prescription;
    const credit = next.creditApprover !== undefined ? next.creditApprover : creditApprover;
    const discountBy =
      next.discountApprover !== undefined ? next.discountApprover : discountApprover;
    setPrescription(rx);
    setCreditApprover(credit);
    setDiscountApprover(discountBy);
    setBusy(true);
    setError(null);
    const input = {
      clientSaleId,
      lines: lines.map((l) => ({
        productId: l.product.id,
        quantity: l.quantity,
        unitPriceXof: l.product.salePriceXof,
      })),
      payments,
      cashTenderedXof: tenderedXof,
      customerId: check.credit > 0 ? (customer?.id ?? null) : null,
      creditApprover: check.credit > 0 ? credit : null,
      prescription: rx,
      discount: discount ? { ...discount, approver: discountBy } : null,
    };
    // Sans Internet : la vente est gardée sur le poste et envoyée plus tard (ADR-0023).
    const sellOffline = async () => {
      const problem = offlineSaleProblem({
        prescription: needsRx,
        credit: check.credit > 0,
        discountApproval: discountNeedsApproval,
      });
      if (problem) throw new Error(problem);
      if (!seller) throw new Error('Session inconnue : reconnectez-vous.');
      const queued = await queueSale({
        userId: seller.id,
        cashierName: seller.fullName,
        totalXof: total,
        sale: { ...input, customerId: null, creditApprover: null, prescription: null },
      });
      await consumeLocalStock(input.lines);
      onDone(provisionalView(queued.localNo, queued.clientCreatedAt, seller.fullName));
    };
    const provisionalView = (localNo: number, at: string, by: string): SaleView => ({
      id: clientSaleId,
      saleNo: 0,
      provisionalNo: localNo,
      pharmacyName: 'PHARVO',
      createdAt: at,
      createdByName: by,
      deviceName: 'ce poste',
      totalXof: total,
      cashTenderedXof: tenderedXof,
      changeXof: check.change,
      prescriptionRef: null,
      prescriptionValidatedByName: null,
      customerName: null,
      creditApprovedByName: null,
      discount: discount
        ? {
            kind: discount.kind,
            value: discount.value,
            grossXof: gross,
            amountXof: discountXof,
            reason: discount.reason,
            approvedByName: null,
          }
        : null,
      lines: lines.map((l, i) => ({
        lineNo: i + 1,
        productName: l.product.name,
        quantity: l.quantity,
        unitPriceXof: l.product.salePriceXof,
        lineTotalXof: l.quantity * l.product.salePriceXof,
        prescriptionRequired: l.product.regulatory.prescriptionRequired,
      })),
      payments: payments.map((p) => ({ ...p, reference: p.reference ?? null })),
    });
    try {
      if (!navigator.onLine) {
        await sellOffline();
        return;
      }
      const sale = await post<SaleView>('/sales', input);
      onDone(sale);
    } catch (e) {
      if (isNetworkError(e)) {
        // Coupure pendant l'envoi : même identifiant, le serveur ne l'enregistrera qu'une fois.
        try {
          await sellOffline();
        } catch (err) {
          setError(errorMessage(err));
        }
      } else if (e instanceof ApiError && e.code === 'approval_required') {
        setPrescription(null);
        setApproval('rx');
      } else if (e instanceof ApiError && e.code === 'credit_approval_required') {
        setCreditApprover(null);
        setApproval('credit');
      } else if (e instanceof ApiError && e.code === 'discount_approval_required') {
        setDiscountApprover(null);
        setApproval('discount');
      } else if (e instanceof ApiError && e.code === 'cash_session_required' && onSessionLost)
        onSessionLost();
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between">
        <h2 className="text-xl font-semibold">Encaissement</h2>
        <div className="text-right">
          {discount && (
            <div className="text-sm text-slate-500 line-through" aria-label="Total avant remise">
              {fmt(gross)}
            </div>
          )}
          <div className="text-2xl font-bold" aria-label="Net à payer">
            {fmt(total)}
          </div>
        </div>
      </div>

      {canDiscount &&
        (discountOpen ? (
          <fieldset className="space-y-3 rounded-xl p-3 ring-1 ring-amber-300">
            <legend className="px-1 text-sm font-medium">Remise exceptionnelle</legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['percent', '%'],
                  ['amount', 'F CFA'],
                ] as const
              ).map(([k, label]) => (
                <label
                  key={k}
                  className={`cursor-pointer rounded-lg px-3 py-2 text-sm ring-1 ${
                    discountKind === k ? 'bg-pharvo-50 ring-pharvo-600' : 'ring-slate-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="discount-kind"
                    className="sr-only"
                    checked={discountKind === k}
                    onChange={() => setDiscountKind(k)}
                  />
                  En {label}
                </label>
              ))}
              <input
                aria-label={discountKind === 'percent' ? 'Remise en %' : 'Remise en F CFA'}
                inputMode="numeric"
                className={`${inputClass} w-32`}
                placeholder={discountKind === 'percent' ? '10' : '500'}
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <label className="block text-sm font-medium">
              Motif de la remise
              <select
                className={`${inputClass} mt-1`}
                value={discountReason}
                onChange={(e) => setDiscountReason(e.target.value)}
              >
                {settings.discountReasons.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Commentaire{discountReason === OTHER_REASON ? ' (obligatoire)' : ' (facultatif)'}
              <input
                className={`${inputClass} mt-1`}
                maxLength={280}
                value={discountComment}
                onChange={(e) => setDiscountComment(e.target.value)}
              />
            </label>
            {discountXof > 0 && !discountProblem && (
              <p className="text-sm">
                Remise de <strong>{fmt(discountXof)}</strong>
                {discountNeedsApproval &&
                  ' : au-delà du seuil, une autre personne habilitée validera avec son code.'}
              </p>
            )}
            {discountProblem && <p className="text-sm text-amber-800">{discountProblem}</p>}
            <button
              type="button"
              className="text-sm font-medium text-slate-600 underline"
              onClick={() => {
                setDiscountOpen(false);
                setDiscountValue('');
                setDiscountComment('');
              }}
            >
              Retirer la remise
            </button>
          </fieldset>
        ) : (
          <button
            type="button"
            className="text-sm font-medium text-pharvo-700 underline"
            onClick={() => setDiscountOpen(true)}
          >
            Accorder une remise
          </button>
        ))}

      <div className="flex flex-wrap gap-2">
        {methods.map((m) => (
          <Button key={m} variant="secondary" onClick={() => only(m)}>
            Tout en {PAYMENT_METHOD_LABELS[m]}
          </Button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {methods.map((m) => (
          <fieldset
            key={m}
            className={`min-w-0 space-y-2 rounded-xl p-3 ring-1 ring-slate-200 ${
              m === 'credit' ? 'sm:col-span-2' : ''
            }`}
          >
            <legend className="px-1 text-sm font-medium">{PAYMENT_METHOD_LABELS[m]}</legend>
            <input
              aria-label={`Montant ${PAYMENT_METHOD_LABELS[m]}`}
              inputMode="numeric"
              className={inputClass}
              placeholder="0"
              value={amounts[m]}
              onChange={(e) => setAmounts({ ...amounts, [m]: e.target.value })}
            />
            {PAYMENT_REFERENCE_REQUIRED[m] && (toInt(amounts[m]) ?? 0) > 0 && (
              <input
                aria-label={`Référence ${PAYMENT_METHOD_LABELS[m]}`}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
                placeholder="Référence de la transaction (vérifiée sur le téléphone)"
                value={refs[m]}
                onChange={(e) => setRefs({ ...refs, [m]: e.target.value })}
              />
            )}
            {m === 'cash' && check.cash > 0 && (
              <input
                aria-label="Espèces remises par le client"
                inputMode="numeric"
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
                placeholder="Espèces remises (pour la monnaie)"
                value={tendered}
                onChange={(e) => setTendered(e.target.value)}
              />
            )}
            {m === 'credit' &&
              check.credit > 0 &&
              (customer ? (
                <CustomerCard customer={customer} onChange={() => setCustomer(null)} />
              ) : (
                <CustomerPicker onPick={setCustomer} />
              ))}
            {m === 'credit' && overLimit && (
              <p className="text-sm text-amber-800">
                Au-delà du plafond ({fmt(customer.availableXof)} disponibles) : un pharmacien
                habilité devra valider.
              </p>
            )}
          </fieldset>
        ))}
      </div>

      <div className="rounded-xl bg-slate-50 p-4 text-sm">
        <div className="flex justify-between">
          <span>Payé</span>
          <span className="font-semibold">{fmt(check.paid)}</span>
        </div>
        {check.credit > 0 && (
          <div className="mt-1 flex justify-between">
            <span>Dont à crédit</span>
            <span className="font-semibold">{fmt(check.credit)}</span>
          </div>
        )}
        {check.change > 0 && (
          <div className="mt-1 flex justify-between text-lg">
            <span>Monnaie à rendre</span>
            <strong aria-label="Monnaie à rendre">{fmt(check.change)}</strong>
          </div>
        )}
        {check.problems.map((p) => (
          <p key={p} className="mt-1 text-amber-800">
            {p}
          </p>
        ))}
        {needsRx && (
          <p className="mt-2 text-amber-800">
            Médicament sur ordonnance : un pharmacien habilité valide la vente.
          </p>
        )}
      </div>

      <ErrorBox error={approval ? null : error} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="secondary" onClick={onBack} disabled={busy}>
          Retour au panier
        </Button>
        <Button
          className="px-8 py-3 text-lg"
          disabled={busy || check.problems.length > 0 || (discountOpen && !!discountProblem)}
          onClick={() => void submit()}
        >
          {busy ? 'Enregistrement…' : 'Valider la vente'}
        </Button>
      </div>

      {approval && (
        <PharmacistApproval
          key={approval}
          kind={approval}
          customerName={customer?.fullName ?? ''}
          busy={busy}
          error={error}
          onCancel={() => {
            setApproval(null);
            setError(null);
          }}
          onSubmit={(reference, approver) => {
            void submit(
              approval === 'rx'
                ? { prescription: { reference, approver } }
                : approval === 'discount'
                  ? { discountApprover: approver }
                  : { creditApprover: approver },
            );
          }}
        />
      )}
    </div>
  );
}

function PharmacistApproval({
  kind,
  customerName,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  kind: 'rx' | 'credit' | 'discount';
  customerName: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (reference: string | null, approver: Approver) => void;
}) {
  const [reference, setReference] = useState('');
  const [login, setLogin] = useState('');
  const [secret, setSecret] = useState('');
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rx-title"
      className="fixed inset-0 z-20 grid place-items-center bg-slate-900/50 p-3"
    >
      <form
        className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(reference.trim() || null, { login, secret });
        }}
      >
        <h2 id="rx-title" className="text-lg font-semibold">
          Validation par un pharmacien
        </h2>
        <p className="text-sm text-slate-600">
          {kind === 'rx'
            ? 'Le panier contient un médicament sur ordonnance. Un pharmacien habilité vérifie l’ordonnance et saisit ses identifiants. Son nom figurera sur la vente.'
            : kind === 'discount'
              ? 'La remise dépasse le seuil de l’officine. Une autre personne habilitée l’accepte en saisissant ses identifiants. Son nom figurera sur la vente.'
              : `Le crédit dépasse le plafond de ${customerName}. Un pharmacien habilité accepte ce dépassement en saisissant ses identifiants. Son nom figurera sur la vente.`}
        </p>
        {kind === 'rx' && (
          <label className="block text-sm font-medium">
            N° ou référence de l’ordonnance (facultatif)
            <input
              className={`${inputClass} mt-1`}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
        )}
        <label className="block text-sm font-medium">
          Identifiant du pharmacien
          <input
            className={`${inputClass} mt-1`}
            autoComplete="off"
            required
            value={login}
            onChange={(e) => setLogin(e.target.value)}
          />
        </label>
        <label className="block text-sm font-medium">
          PIN ou mot de passe du pharmacien
          <input
            type="password"
            className={`${inputClass} mt-1`}
            autoComplete="off"
            required
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        </label>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy || !login || !secret}>
            {kind === 'rx'
              ? 'Valider la délivrance'
              : kind === 'discount'
                ? 'Accepter la remise'
                : 'Accepter le crédit'}
          </Button>
        </div>
      </form>
    </div>
  );
}

function Receipt({ sale, onNext }: { sale: SaleView; onNext: () => void }) {
  const date = new Intl.DateTimeFormat('fr-SN', {
    timeZone: 'Africa/Dakar',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(sale.createdAt));
  return (
    <section className="w-full max-w-md space-y-4">
      <div
        className={
          sale.provisionalNo
            ? 'rounded-xl bg-amber-50 p-4 text-amber-900 ring-1 ring-amber-300'
            : 'rounded-xl bg-emerald-50 p-4 text-emerald-800 ring-1 ring-emerald-200'
        }
      >
        {sale.provisionalNo ? (
          <strong>
            Vente hors-ligne H-{sale.provisionalNo} gardée sur ce poste. Elle sera envoyée dès le
            retour d’Internet.
          </strong>
        ) : (
          <strong>Vente n° {sale.saleNo} enregistrée.</strong>
        )}
        {sale.changeXof > 0 && (
          <div className="mt-1 text-lg">
            Monnaie à rendre : <strong>{fmt(sale.changeXof)}</strong>
          </div>
        )}
      </div>
      <div className="ticket rounded-xl bg-white p-4 font-mono text-sm shadow-sm ring-1 ring-slate-200">
        <div className="text-center">
          <div className="font-bold">{sale.pharmacyName}</div>
          <div>
            {sale.provisionalNo
              ? `Ticket provisoire H-${sale.provisionalNo}`
              : `Ticket n° ${sale.saleNo}`}{' '}
            · {date}
          </div>
          <div>
            Caisse : {sale.deviceName} · {sale.createdByName}
          </div>
        </div>
        <hr className="my-2 border-dashed border-slate-400" />
        {sale.lines.map((l) => (
          <div key={l.lineNo}>
            <div>{l.productName}</div>
            <div className="flex justify-between">
              <span>
                {l.quantity} × {fmt(l.unitPriceXof)}
              </span>
              <span>{fmt(l.lineTotalXof)}</span>
            </div>
          </div>
        ))}
        <hr className="my-2 border-dashed border-slate-400" />
        {sale.discount && (
          <>
            <div className="flex justify-between">
              <span>Sous-total</span>
              <span>{fmt(sale.discount.grossXof)}</span>
            </div>
            <div className="flex justify-between">
              <span>
                Remise
                {sale.discount.kind === 'percent' ? ` ${sale.discount.value} %` : ''} (
                {sale.discount.reason})
              </span>
              <span>−{fmt(sale.discount.amountXof)}</span>
            </div>
          </>
        )}
        <div className="flex justify-between font-bold">
          <span>TOTAL</span>
          <span>{fmt(sale.totalXof)}</span>
        </div>
        {sale.payments.map((p) => (
          <div key={p.method} className="flex justify-between">
            <span>
              {PAYMENT_METHOD_LABELS[p.method]}
              {p.reference ? ` (${p.reference})` : ''}
            </span>
            <span>{fmt(p.amountXof)}</span>
          </div>
        ))}
        {sale.cashTenderedXof !== null && (
          <>
            <div className="flex justify-between">
              <span>Espèces remises</span>
              <span>{fmt(sale.cashTenderedXof)}</span>
            </div>
            <div className="flex justify-between">
              <span>Monnaie rendue</span>
              <span>{fmt(sale.changeXof)}</span>
            </div>
          </>
        )}
        {sale.customerName && <div className="mt-2">Client : {sale.customerName}</div>}
        {sale.creditApprovedByName && <div>Crédit accepté par {sale.creditApprovedByName}</div>}
        {sale.discount?.approvedByName && (
          <div>Remise accordée avec l’accord de {sale.discount.approvedByName}</div>
        )}
        {sale.prescriptionValidatedByName && (
          <div className="mt-2">
            Délivrance sur ordonnance validée par {sale.prescriptionValidatedByName}
            {sale.prescriptionRef ? ` (réf. ${sale.prescriptionRef})` : ''}
          </div>
        )}
        <div className="mt-2 text-center">Merci de votre visite</div>
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => window.print()}>
          Imprimer le ticket
        </Button>
        <Button className="flex-1" autoFocus onClick={onNext}>
          Nouvelle vente
        </Button>
      </div>
    </section>
  );
}
