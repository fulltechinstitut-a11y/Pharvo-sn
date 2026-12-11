import { MAX_SHIFTS, WEEKDAY_LABELS, WEEKDAYS, type Shift } from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import type { Group } from '../types';
import { Button, Card, ErrorBox, inputClass, Notice, useAction, useResource } from '../ui';

const blank = (): Shift => ({ name: '', start: '', groupId: null, days: [...WEEKDAYS] });

/**
 * Shifts et heures de relais (S8, ADR-0016) : liste ordonnée, le premier shift ouvre la journée
 * de caisse. Sert au rapport de journée par shift et au rappel de relève sur les postes.
 */
export function ShiftsSetting() {
  const current = useResource(() => get<{ shifts: Shift[] }>('/cash/settings'));
  // Équipes : facultatif (le droit de les consulter peut manquer).
  const groups = useResource(() => get<Group[]>('/groups').catch(() => [] as Group[]));
  const [rows, setRows] = useState<Shift[] | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (current.data && rows === null) setRows(current.data.shifts);
  }, [current.data, rows]);

  const list = rows ?? [];
  const activeGroups = (groups.data ?? []).filter((g) => g.status === 'active');
  const update = (i: number, patch: Partial<Shift>) => {
    setSaved(false);
    setRows(list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...list];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    setSaved(false);
    setRows(next);
  };

  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Shifts et heures de relais</h2>
      <Card className="max-w-3xl space-y-4 p-4">
        <p className="text-sm text-slate-600">
          Listez les shifts dans l’ordre de la journée. Le premier ouvre la journée de caisse (le
          rapport de journée va de son heure à la même heure le lendemain) ; chaque shift se termine
          quand le suivant commence. À chaque heure de relais, les postes affichent un rappel de
          relève les jours de présence. Sans shift, la journée va de minuit à minuit.
        </p>
        {list.length === 0 && rows !== null && (
          <p className="text-sm text-slate-500">Aucun shift défini.</p>
        )}
        <ol className="space-y-3">
          {list.map((s, i) => (
            <li
              key={i}
              className="space-y-2 rounded-lg border border-slate-200 p-3"
              aria-label={`Shift ${i + 1}`}
            >
              <div className="flex flex-wrap items-end gap-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Nom</span>
                  <input
                    className={`${inputClass} w-40`}
                    value={s.name}
                    maxLength={40}
                    placeholder="Matin"
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Relais à</span>
                  <input
                    type="time"
                    className={`${inputClass} w-32`}
                    value={s.start}
                    onChange={(e) => update(i, { start: e.target.value })}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Équipe</span>
                  <select
                    className={`${inputClass} w-48`}
                    value={s.groupId ?? ''}
                    onChange={(e) => update(i, { groupId: e.target.value || null })}
                  >
                    <option value="">Aucune</option>
                    {activeGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="ml-auto flex gap-1">
                  <Button
                    variant="ghost"
                    aria-label={`Monter ${s.name || `le shift ${i + 1}`}`}
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`Descendre ${s.name || `le shift ${i + 1}`}`}
                    disabled={i === list.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`Retirer ${s.name || `le shift ${i + 1}`}`}
                    onClick={() => {
                      setSaved(false);
                      setRows(list.filter((_, j) => j !== i));
                    }}
                  >
                    ✕
                  </Button>
                </div>
              </div>
              <fieldset className="flex flex-wrap items-center gap-3 text-sm">
                <legend className="sr-only">Jours de présence</legend>
                <span className="text-xs font-medium text-slate-600">Jours :</span>
                {WEEKDAYS.map((d) => (
                  <label key={d} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={s.days.includes(d)}
                      onChange={(e) =>
                        update(i, {
                          days: e.target.checked
                            ? [...s.days, d].sort((a, b) => a - b)
                            : s.days.filter((x) => x !== d),
                        })
                      }
                    />
                    {WEEKDAY_LABELS[d]}
                  </label>
                ))}
              </fieldset>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={list.length >= MAX_SHIFTS || rows === null}
            onClick={() => {
              setSaved(false);
              setRows([...list, blank()]);
            }}
          >
            Ajouter un shift
          </Button>
          <Button
            disabled={busy || rows === null}
            onClick={() => {
              setSaved(false);
              void run(async () => {
                const r = await post<{ shifts: Shift[] }>('/cash/settings/shifts', {
                  shifts: list.map((s) => ({ ...s, name: s.name.trim() })),
                });
                setRows(r.shifts);
                setSaved(true);
              });
            }}
          >
            Enregistrer les shifts
          </Button>
        </div>
        <ErrorBox error={error ?? current.error} />
        {saved && (
          <Notice>
            Enregistré. Le rapport de journée suit ces shifts ; les postes affichent le rappel à
            leur prochain chargement.
          </Notice>
        )}
      </Card>
    </section>
  );
}
