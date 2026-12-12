/**
 * Coupure de 8 heures au comptoir (S10, 3e lot ; ADR-0023) : le poste vend sans Internet, subit
 * des coupures de courant (rechargement des modules sur le même disque IndexedDB simulé), perd la
 * connexion au milieu d'un envoi, puis vide sa file. Rien ne doit être perdu ni compté deux fois.
 */
import type { SaleInput } from '@pharvo/domain';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PRODUCT = '22222222-2222-4222-8222-222222222222';
const MOUSSA = '11111111-1111-4111-8111-111111111111';
const START = Date.parse('2026-12-12T08:00:00.000Z');
const SALES = 150;

type Outbox = typeof import('./outbox');

/** Démarre (ou redémarre) le poste sur ce disque. */
async function boot(disk: IDBFactory): Promise<Outbox> {
  vi.resetModules();
  (await import('./store')).useIndexedDbForTests(disk);
  (await import('../device')).deviceStore.set({ id: 'dev-1', secret: 's3cret' });
  return import('./outbox');
}

const sale = (): SaleInput => ({
  clientSaleId: crypto.randomUUID(),
  lines: [{ productId: PRODUCT, quantity: 1, unitPriceXof: 600 }],
  payments: [{ method: 'cash', amountXof: 600, reference: null }],
  cashTenderedXof: null,
  customerId: null,
  discount: null,
  creditApprover: null,
  prescription: null,
});

/** Serveur idempotent : même identifiant, même numéro de ticket. */
function fakeServer() {
  const saleNos = new Map<string, number>();
  const received: string[] = [];
  let failAfter = Infinity;
  let hangOn: number | null = null;
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    const id = (JSON.parse(String(init.body)) as { sale: { clientSaleId: string } }).sale
      .clientSaleId;
    received.push(id);
    if (hangOn !== null && received.length === hangOn) {
      // Le courant tombe pendant la requête : le serveur a enregistré, la réponse est perdue.
      if (!saleNos.has(id)) saleNos.set(id, saleNos.size + 1);
      return new Promise<Response>(() => undefined);
    }
    if (received.length > failAfter) return Promise.reject(new TypeError('offline'));
    if (!saleNos.has(id)) saleNos.set(id, saleNos.size + 1);
    return Promise.resolve(
      new Response(JSON.stringify({ status: 'confirmed', saleId: id, saleNo: saleNos.get(id) })),
    );
  });
  return {
    fetch,
    received,
    saleNos,
    failAfter: (n: number) => void (failAfter = n),
    hangOn: (n: number | null) => void (hangOn = n),
    reset: () => {
      failAfter = Infinity;
      hangOn = null;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('coupure de 8 heures', () => {
  it('garde 150 ventes à travers des coupures de courant et les envoie une seule fois', async () => {
    const disk = new IDBFactory();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline'))),
    );
    let outbox = await boot(disk);
    const ids: string[] = [];

    // 150 ventes en 8 h, une coupure de courant toutes les 50 ventes.
    for (let i = 0; i < SALES; i++) {
      vi.setSystemTime(START + Math.round((i * 8 * 3_600_000) / SALES));
      const s = sale();
      ids.push(s.clientSaleId);
      await outbox.queueSale({ userId: MOUSSA, cashierName: 'Moussa Ba', totalXof: 600, sale: s });
      if ((i + 1) % 50 === 0) outbox = await boot(disk);
    }
    // Pendant la coupure, les envois échouent sans rien perdre.
    await outbox.flushOutbox();
    let entries = await outbox.outboxEntries();
    expect(entries).toHaveLength(SALES);
    expect(new Set(entries.map((e) => e.localNo)).size).toBe(SALES);
    expect(Math.max(...entries.map((e) => e.localNo))).toBe(SALES);
    expect(entries.every((e) => e.status === 'local')).toBe(true);

    // Internet revient : 40 ventes passent, puis la connexion retombe.
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    server.failAfter(40);
    await outbox.flushOutbox();
    entries = await outbox.outboxEntries();
    expect(entries.filter((e) => e.status === 'confirmed')).toHaveLength(40);
    expect(entries.filter((e) => e.status === 'local')).toHaveLength(SALES - 40);

    // Retour d'Internet, puis coupure de courant au milieu d'un envoi.
    server.reset();
    server.hangOn(server.received.length + 10);
    void outbox.flushOutbox();
    await vi.waitFor(() => expect(server.received.length).toBe(51));
    outbox = await boot(disk);
    const stuck = (await outbox.outboxEntries()).find((e) => e.status === 'sent');
    expect(stuck).toBeDefined();

    // Après le redémarrage, tout part ; la vente interrompue est renvoyée sans doublon.
    server.reset();
    await outbox.flushOutbox();
    entries = await outbox.outboxEntries();
    expect(entries.every((e) => e.status === 'confirmed')).toBe(true);
    expect(server.saleNos.size).toBe(SALES);
    expect(new Set(entries.map((e) => e.saleNo)).size).toBe(SALES);
    expect(entries.find((e) => e.id === stuck!.id)!.saleNo).toBe(server.saleNos.get(stuck!.id));
    expect(server.received.filter((id) => id === stuck!.id)).toHaveLength(2);
    // Envoyées dans l'ordre où elles ont été faites.
    const order = server.received.filter((id, i, all) => all.indexOf(id) === i);
    expect(order).toEqual(ids);
  });

  it('deux ventes enregistrées au même instant reçoivent des numéros provisoires distincts', async () => {
    const outbox = await boot(new IDBFactory());
    const [a, b] = await Promise.all([
      outbox.queueSale({ userId: MOUSSA, cashierName: 'Moussa Ba', totalXof: 600, sale: sale() }),
      outbox.queueSale({ userId: MOUSSA, cashierName: 'Moussa Ba', totalXof: 600, sale: sale() }),
    ]);
    expect(new Set([a.localNo, b.localNo]).size).toBe(2);
  });
});
