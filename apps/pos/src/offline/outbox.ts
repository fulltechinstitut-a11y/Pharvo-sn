import type { OfflineSyncResult, SaleInput, SyncStatus } from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { deviceStore } from '../device';
import { kv, outboxStore } from './store';

/**
 * File des ventes faites hors-ligne (ADR-0023). Chaque vente est écrite sur le disque du poste
 * avant que le ticket ne s'affiche, puis envoyée par le poste dès qu'Internet revient. Un renvoi
 * ne crée jamais de doublon (même identifiant). Les ventes en conflit ou rejetées restent
 * affichées : le serveur les garde pour une décision humaine.
 */
export interface OutboxEntry {
  id: string;
  userId: string;
  cashierName: string;
  /** Numéro provisoire du ticket sur ce poste (le numéro définitif vient du serveur). */
  localNo: number;
  clientCreatedAt: string;
  totalXof: number;
  sale: SaleInput;
  status: SyncStatus;
  saleNo?: number;
  message?: string;
  updatedAt: string;
  [key: string]: unknown;
}

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export async function outboxEntries(): Promise<OutboxEntry[]> {
  const all = await outboxStore.all<OutboxEntry>();
  // Plus récentes d'abord ; à heure égale, le numéro provisoire départage.
  return all.sort(
    (a, b) => b.clientCreatedAt.localeCompare(a.clientCreatedAt) || b.localNo - a.localNo,
  );
}

export async function queueSale(entry: {
  userId: string;
  cashierName: string;
  totalXof: number;
  sale: SaleInput;
}): Promise<OutboxEntry> {
  const localNo = ((await kv.get<number>('localSaleNo')) ?? 0) + 1;
  await kv.set('localSaleNo', localNo);
  const now = new Date().toISOString();
  const record: OutboxEntry = {
    ...entry,
    id: entry.sale.clientSaleId,
    localNo,
    clientCreatedAt: now,
    status: 'local',
    updatedAt: now,
  };
  await outboxStore.put(record);
  changed();
  return record;
}

async function update(entry: OutboxEntry, patch: Partial<OutboxEntry>): Promise<void> {
  await outboxStore.put({ ...entry, ...patch, updatedAt: new Date().toISOString() });
  changed();
}

let flushing: Promise<void> | null = null;

/** Envoie les ventes en attente, dans l'ordre où elles ont été faites. */
export function flushOutbox(): Promise<void> {
  return (flushing ??= send().finally(() => {
    flushing = null;
  }));
}

async function send(): Promise<void> {
  const device = deviceStore.get();
  if (!device) return;
  const pending = (await outboxEntries())
    .filter((e) => e.status === 'local' || e.status === 'sent')
    .reverse();
  for (const entry of pending) {
    await update(entry, { status: 'sent' });
    let res: Response;
    try {
      res = await fetch('/api/sync/sales', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-pharvo-device': device.id,
          'x-pharvo-device-secret': device.secret,
        },
        body: JSON.stringify({
          userId: entry.userId,
          clientCreatedAt: entry.clientCreatedAt,
          sale: entry.sale,
        }),
      });
    } catch {
      await update(entry, { status: 'local' });
      return; // Toujours pas d'Internet : on réessaiera.
    }
    if (!res.ok) {
      // Poste retiré, requête refusée ou panne du serveur : la vente reste en attente.
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      await update(entry, { status: 'local', message: body.message ?? `Erreur ${res.status}` });
      return;
    }
    const result = (await res.json()) as OfflineSyncResult;
    await update(
      entry,
      result.status === 'confirmed'
        ? { status: 'confirmed', saleNo: result.saleNo, message: undefined }
        : { status: result.status, message: result.message },
    );
  }
}

/** Démarre l'envoi automatique : au retour d'Internet et toutes les 30 secondes. */
export function startOutboxSync(intervalMs = 30_000): () => void {
  const run = () => {
    if (navigator.onLine) void flushOutbox();
  };
  window.addEventListener('online', run);
  const timer = window.setInterval(run, intervalMs);
  run();
  return () => {
    window.removeEventListener('online', run);
    window.clearInterval(timer);
  };
}

/** File du poste, mise à jour à chaque changement. */
export function useOutbox(): OutboxEntry[] {
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void outboxEntries().then((e) => alive && setEntries(e));
    listeners.add(load);
    load();
    return () => {
      alive = false;
      listeners.delete(load);
    };
  }, []);
  return entries;
}
