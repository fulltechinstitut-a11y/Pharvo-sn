/**
 * Mesure de charge contre une API PHARVO en ligne (S12, 2e lot ; ADR-0029). À lancer seulement
 * à la demande de la titulaire, sur une officine de démonstration.
 *
 * Lecture seule : santé, recherche produit et scan de code-barres, par plusieurs « postes » en
 * parallèle. Rien n'est écrit. Cible du PRD (§15) : réponse < 1 s après scan ou recherche.
 *
 * Variables (jamais écrites dans le dépôt) :
 *   LOAD_API_URL   adresse de l'API, ex. https://pharvo-api.vercel.app/api
 *   LOAD_TOKEN     jeton d'une session de l'officine de démonstration (droit « Stock — Consulter »)
 *   LOAD_POSTES    postes simultanés (défaut 10)
 *   LOAD_REQUESTS  requêtes par poste (défaut 30)
 *
 *   pnpm --filter @pharvo/api load:test
 */
const api = (process.env.LOAD_API_URL ?? '').replace(/\/$/, '');
const token = process.env.LOAD_TOKEN ?? '';
const postes = Number(process.env.LOAD_POSTES ?? 10);
const perPoste = Number(process.env.LOAD_REQUESTS ?? 30);
const TARGET_MS = 1_000;

if (!api || !token) {
  console.error('LOAD_API_URL et LOAD_TOKEN sont requis (voir l’en-tête du script).');
  process.exit(2);
}

interface Sample {
  kind: string;
  ms: number;
  ok: boolean;
}

async function timed(kind: string, path: string): Promise<Sample> {
  const t0 = performance.now();
  try {
    const res = await fetch(`${api}${path}`, { headers: { authorization: `Bearer ${token}` } });
    await res.arrayBuffer();
    return { kind, ms: performance.now() - t0, ok: res.ok || res.status === 404 };
  } catch {
    return { kind, ms: performance.now() - t0, ok: false };
  }
}

const pct = (v: number[], p: number) => {
  const s = [...v].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! : 0;
};

async function main() {
  const health = await timed('santé', '/health');
  if (!health.ok) throw new Error('API injoignable');
  const products = (await (
    await fetch(`${api}/catalog/products?limit=200`, {
      headers: { authorization: `Bearer ${token}` },
    })
  ).json()) as { name: string; barcodes: string[] }[];
  if (!Array.isArray(products) || !products.length) {
    throw new Error('Jeton refusé ou catalogue vide : utilisez une officine de démonstration');
  }
  const words = products.map((p) => p.name.split(' ')[0]!).filter((w) => w.length >= 3);
  const codes = products.flatMap((p) => p.barcodes);

  const samples: Sample[] = [];
  const started = performance.now();
  await Promise.all(
    Array.from({ length: postes }, async (_, poste) => {
      for (let i = 0; i < perPoste; i++) {
        const k = poste * perPoste + i;
        samples.push(
          k % 2 === 0 || !codes.length
            ? await timed(
                'recherche',
                `/catalog/products?q=${encodeURIComponent(words[k % words.length]!)}&limit=20`,
              )
            : await timed(
                'scan',
                `/catalog/barcodes/${encodeURIComponent(codes[k % codes.length]!)}`,
              ),
        );
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;

  console.log(`\n${postes} postes × ${perPoste} requêtes en ${seconds.toFixed(1)} s`);
  let pass = true;
  for (const kind of ['recherche', 'scan']) {
    const s = samples.filter((x) => x.kind === kind);
    if (!s.length) continue;
    const ms = s.map((x) => x.ms);
    const errors = s.filter((x) => !x.ok).length;
    const ok = pct(ms, 95) < TARGET_MS && errors === 0;
    pass &&= ok;
    console.log(
      `${ok ? '✔' : '✘'} ${kind.padEnd(9)} n=${s.length}  médiane ${pct(ms, 50).toFixed(0)} ms  p95 ${pct(ms, 95).toFixed(0)} ms  max ${Math.max(...ms).toFixed(0)} ms  erreurs ${errors}`,
    );
  }
  console.log(pass ? '\nCible < 1 s tenue (p95).' : '\nCible < 1 s NON tenue : voir ci-dessus.');
  process.exit(pass ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error((e as Error).message);
  process.exit(2);
});
