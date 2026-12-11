import { describe, expect, it } from 'vitest';
import {
  dakarMinutes,
  evaluatePermission,
  permissionGrantSchema,
  permissionSetSchema,
  ROLE_TEMPLATES,
  type PermissionGrant,
} from './permissions';

const DEVICE = '11111111-1111-4111-8111-111111111111';
const OTHER_DEVICE = '22222222-2222-4222-8222-222222222222';
const GROUP = '33333333-3333-4333-8333-333333333333';

const grant = (input: unknown): PermissionGrant => permissionGrantSchema.parse(input);
const ctx = (over: Partial<Parameters<typeof evaluatePermission>[3]> = {}) => ({
  now: new Date('2026-12-08T10:00:00Z'),
  deviceId: DEVICE,
  activeGroupIds: [] as string[],
  ...over,
});

describe('evaluatePermission', () => {
  it('refuse sans permission correspondante', () => {
    const grants = [grant({ module: 'sales', action: 'view' })];
    expect(evaluatePermission(grants, 'sales', 'create', ctx())).toEqual({
      allowed: false,
      reason: 'no_permission',
    });
  });

  it('applique les limites de poste, de groupe et de période', () => {
    const limited = grant({
      module: 'sales',
      action: 'create',
      limits: { deviceIds: [DEVICE], groupIds: [GROUP], validUntil: '2026-12-31T00:00:00Z' },
    });
    expect(evaluatePermission([limited], 'sales', 'create', ctx()).allowed).toBe(false);
    expect(
      evaluatePermission([limited], 'sales', 'create', ctx({ activeGroupIds: [GROUP] })).allowed,
    ).toBe(true);
    expect(
      evaluatePermission(
        [limited],
        'sales',
        'create',
        ctx({ activeGroupIds: [GROUP], deviceId: OTHER_DEVICE }),
      ),
    ).toEqual({ allowed: false, reason: 'device_not_allowed' });
    expect(
      evaluatePermission(
        [limited],
        'sales',
        'create',
        ctx({ activeGroupIds: [GROUP], now: new Date('2027-01-02T10:00:00Z') }),
      ),
    ).toEqual({ allowed: false, reason: 'outside_period' });
  });

  it('gère une plage horaire de nuit qui passe minuit (heure de Dakar)', () => {
    const night = grant({
      module: 'cash_session',
      action: 'create',
      limits: { hours: { from: '22:00', to: '06:00' } },
    });
    const at = (iso: string) =>
      evaluatePermission([night], 'cash_session', 'create', ctx({ now: new Date(iso) })).allowed;
    expect(at('2026-12-08T23:30:00Z')).toBe(true);
    expect(at('2026-12-08T05:59:00Z')).toBe(true);
    expect(at('2026-12-08T06:00:00Z')).toBe(false);
    expect(at('2026-12-08T12:00:00Z')).toBe(false);
  });

  it('refuse au-delà du plafond et exige une double validation au-delà du seuil', () => {
    const discount = grant({
      module: 'discount_price',
      action: 'validate',
      limits: { maxAmountXof: 50_000, secondApprovalAboveXof: 10_000 },
    });
    const run = (amountXof: number) =>
      evaluatePermission([discount], 'discount_price', 'validate', ctx({ amountXof }));
    expect(run(5_000)).toEqual({ allowed: true, scope: 'all', requiresSecondApproval: false });
    expect(run(20_000)).toEqual({ allowed: true, scope: 'all', requiresSecondApproval: true });
    expect(run(60_000)).toEqual({ allowed: false, reason: 'amount_exceeded' });
  });

  it('applique le seuil de l’officine quand le rôle ne fixe pas le sien (ADR-0018)', () => {
    const own = grant({ module: 'cancellation', action: 'cancel' });
    const strict = grant({
      module: 'cancellation',
      action: 'cancel',
      limits: { secondApprovalAboveXof: 2_000 },
    });
    const run = (g: PermissionGrant, amountXof: number) =>
      evaluatePermission(
        [g],
        'cancellation',
        'cancel',
        ctx({ amountXof, defaultSecondApprovalAboveXof: 10_000 }),
      );
    expect(run(own, 10_000)).toMatchObject({ requiresSecondApproval: false });
    expect(run(own, 10_001)).toMatchObject({ requiresSecondApproval: true });
    expect(run(strict, 5_000)).toMatchObject({ requiresSecondApproval: true });
  });

  it('retient la permission la plus favorable quand plusieurs rôles se cumulent', () => {
    const team = grant({ module: 'users_groups', action: 'view', scope: 'team' });
    const all = grant({ module: 'users_groups', action: 'view', scope: 'all' });
    const decision = evaluatePermission([team, all], 'users_groups', 'view', ctx());
    expect(decision).toEqual({ allowed: true, scope: 'all', requiresSecondApproval: false });
  });
});

describe('schémas et modèles', () => {
  it('refuse un couple module × action en double et une limite inconnue', () => {
    expect(
      permissionSetSchema.safeParse([
        { module: 'sales', action: 'view' },
        { module: 'sales', action: 'view' },
      ]).success,
    ).toBe(false);
    expect(
      permissionGrantSchema.safeParse({ module: 'sales', action: 'view', limits: { foo: 1 } })
        .success,
    ).toBe(false);
  });

  it('fournit des rôles modèles valides, sans droit de paramétrage des rôles', () => {
    for (const t of ROLE_TEMPLATES) {
      const set = permissionSetSchema.parse(t.grants);
      expect(set.some((x) => x.module === 'roles_permissions' && x.action !== 'view')).toBe(false);
    }
    expect(ROLE_TEMPLATES.map((t) => t.key)).toEqual([
      'pharmacist',
      'shift_lead',
      'cashier',
      'seller',
      'receiver',
      'auditor',
    ]);
  });

  it('calcule l’heure de Dakar (UTC+0)', () => {
    expect(dakarMinutes(new Date('2026-12-08T13:45:00Z'))).toBe(13 * 60 + 45);
  });
});
