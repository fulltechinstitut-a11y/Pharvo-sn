/** Illustrations de l'interface, dessinées en HTML : aucune donnée réelle. */

function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-full ${className}`} />;
}

/** Aperçu d'une session de caisse : responsable, moyens de paiement, journal. */
export function SessionPreview() {
  const payments = [
    { label: 'Espèces', amount: '184 500', share: 'w-[46%]' },
    { label: 'Wave', amount: '121 000', share: 'w-[30%]' },
    { label: 'Orange Money', amount: '67 250', share: 'w-[17%]' },
    { label: 'Carte', amount: '28 000', share: 'w-[7%]' },
  ];
  const journal = [
    { time: '07:58', text: 'Ouverture de session — fonds 50 000', tag: 'Awa D.' },
    { time: '09:12', text: 'Vente #A-1042 — Wave + espèces', tag: 'Awa D.' },
    { time: '13:59', text: 'Passation vers l’équipe du soir', tag: 'Compté' },
  ];
  return (
    <div
      className="relative mx-auto w-full max-w-md rounded-3xl border border-brand-100 bg-white p-5 shadow-2xl shadow-brand-900/15"
      aria-hidden="true"
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-brand-600">
            Session de caisse
          </p>
          <p className="text-lg font-semibold text-brand-900">Comptoir 1 · Équipe du matin</p>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">
          <Dot className="bg-brand-600" /> Ouverte
        </span>
      </div>

      <div className="mt-4 rounded-2xl bg-brand-900 p-4 text-white">
        <p className="text-xs text-brand-200">Encaissé depuis 07:58</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight">
          400 750 <span className="text-base font-normal text-brand-200">F CFA</span>
        </p>
        <div className="mt-3 space-y-2">
          {payments.map((p) => (
            <div key={p.label} className="text-xs">
              <div className="flex justify-between text-brand-100">
                <span>{p.label}</span>
                <span className="tabular-nums">{p.amount}</span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-white/10">
                <div className={`bg-gradient-accent h-1.5 rounded-full ${p.share}`} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <ul className="mt-4 space-y-2">
        {journal.map((j) => (
          <li key={j.time} className="flex items-center gap-3 text-sm">
            <span className="w-11 shrink-0 tabular-nums text-slate-500">{j.time}</span>
            <span className="min-w-0 flex-1 truncate text-slate-700">{j.text}</span>
            <span className="rounded-md bg-accent-50 px-2 py-0.5 text-xs font-medium text-accent-600">
              {j.tag}
            </span>
          </li>
        ))}
      </ul>

      <div className="absolute -bottom-5 -left-4 hidden rounded-2xl border border-brand-100 bg-white px-4 py-3 shadow-xl sm:block">
        <p className="text-xs text-slate-500">Écart à la passation</p>
        <p className="font-semibold text-brand-800">0 F CFA · confirmé</p>
      </div>
    </div>
  );
}

/** Aperçu de la passation entre deux équipes. */
export function HandoverPreview() {
  return (
    <div className="rounded-3xl bg-brand-50 p-6" aria-hidden="true">
      <div className="grid gap-3 sm:grid-cols-2">
        {[
          { who: 'Équipe sortante', name: 'Awa D.', step: 'Compte la caisse', value: '184 500' },
          {
            who: 'Équipe entrante',
            name: 'Moussa F.',
            step: 'Confirme le montant',
            value: '184 500',
          },
        ].map((s) => (
          <div key={s.who} className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="text-xs uppercase tracking-wider text-brand-600">{s.who}</p>
            <p className="mt-1 font-semibold text-brand-900">{s.name}</p>
            <p className="mt-3 text-sm text-slate-500">{s.step}</p>
            <p className="text-xl font-semibold tabular-nums text-brand-800">{s.value} F</p>
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3 rounded-2xl bg-white p-4 shadow-sm">
        <span className="bg-gradient-accent flex h-9 w-9 items-center justify-center rounded-full text-white">
          ✓
        </span>
        <div className="text-sm">
          <p className="font-semibold text-brand-900">Passation confirmée à 14:02</p>
          <p className="text-slate-500">Espèces · Wave · Orange Money rapprochés séparément</p>
        </div>
      </div>
    </div>
  );
}

/** Aperçu du journal chaîné. */
export function JournalPreview() {
  const rows = [
    { op: 'sale.recorded', hash: '9f3a…c21e' },
    { op: 'payment.wave', hash: '41b7…08d2' },
    { op: 'role.updated', hash: 'e0c5…7a9f' },
  ];
  return (
    <div className="rounded-3xl bg-brand-900 p-6 text-white" aria-hidden="true">
      <p className="text-xs uppercase tracking-wider text-brand-200">Journal des opérations</p>
      <ol className="mt-4 space-y-3">
        {rows.map((r, i) => (
          <li key={r.op} className="flex items-center gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-xs">
              {i + 1}
            </span>
            <code className="flex-1 text-sm text-brand-100">{r.op}</code>
            <code className="rounded bg-white/10 px-2 py-0.5 text-xs text-accent-400">
              {r.hash}
            </code>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-sm text-brand-200">
        Chaque empreinte dépend de la précédente : la chaîne se vérifie de bout en bout.
      </p>
    </div>
  );
}
