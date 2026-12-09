import { StatusBar } from './StatusBar';

export function App() {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <header className="flex items-center gap-3 bg-pharvo-700 px-4 py-2 text-white">
        <img src="/logo.png" alt="" className="h-8 w-8 rounded" />
        <span className="font-semibold">PHARVO · Poste de caisse</span>
        <span className="ml-auto text-sm opacity-80">Aucune session ouverte</span>
      </header>
      <StatusBar />
      <main className="grid flex-1 place-items-center p-8 text-center">
        <p className="max-w-md text-lg">
          Sprint S0 : squelette du poste de caisse. La vente, les sessions et la passation arrivent
          aux sprints S6 à S8.
        </p>
      </main>
    </div>
  );
}
