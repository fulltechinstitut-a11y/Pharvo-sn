import { MODULES } from './modules';
import { useApiHealth, type ApiState } from './useApiHealth';

const API_LABEL: Record<ApiState, string> = {
  loading: 'API : vérification…',
  ok: 'API : opérationnelle',
  degraded: 'API : base de données indisponible',
  unreachable: 'API : injoignable',
};

export function App() {
  const api = useApiHealth();
  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <nav className="w-64 shrink-0 bg-pharvo-700 p-4 text-white">
        <div className="mb-6 flex items-center gap-2">
          <img src="/logo.png" alt="" className="h-8 w-8 rounded" />
          <span className="font-semibold">PHARVO</span>
        </div>
        <ul className="space-y-1 text-sm">
          {MODULES.map((m) => (
            <li key={m.label} className="flex justify-between rounded px-2 py-1 opacity-80">
              <span>{m.label}</span>
              <span className="text-xs opacity-70">{m.sprint}</span>
            </li>
          ))}
        </ul>
      </nav>
      <main className="flex-1 p-8">
        <h1 className="text-2xl font-semibold">Back-office gérant</h1>
        <p className="mt-2 text-slate-600">
          Chaque chiffre a une origine. Chaque opération a un responsable. Chaque écart peut être
          investigué.
        </p>
        <p className="mt-6 inline-block rounded bg-white px-3 py-1 text-sm shadow">
          {API_LABEL[api]}
        </p>
      </main>
    </div>
  );
}
