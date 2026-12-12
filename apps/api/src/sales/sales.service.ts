import { Injectable } from '@nestjs/common';
import {
  checkPayments,
  dakarToday,
  discountAmount,
  evaluatePermission,
  exceedsLimit,
  lineTotal,
  pickFefo,
  regulatorySchema,
  saleTotal,
  type DiscountKind,
  type PaymentMethod,
  type PermissionModule,
  type SaleInput,
} from '@pharvo/domain';
import type { PoolClient } from 'pg';
import { now, PermissionsService } from '../access/permissions.service';
import { requireOpenCashSession } from '../cash/open-session';
import {
  ApprovalRequiredError,
  ConflictError,
  StockConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessLogService } from '../identity/access-log.service';
import { AuthService } from '../identity/auth.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { PricingService } from '../pricing/pricing.service';

/**
 * Vente hors-ligne enregistrée au back-office par une personne habilitée (ADR-0024), au nom du
 * caissier : la décision tient lieu de validation (remise, ordonnance si le décideur peut la
 * valider) et tout s'écrit dans une seule transaction.
 */
export interface SaleResolution {
  /** Caisse ouverte qui reçoit la vente. */
  cashSessionId: string;
  decider: AuthContext;
  /** Conflit de stock : couvre le manque sur ce lot avant de vendre. Sinon, le conflit reste. */
  coverShortage?: (
    client: PoolClient,
    s: { productId: string; productName: string; lotId: string; missing: number },
  ) => Promise<void>;
  /** Écrit la décision, dans la même transaction que la vente. */
  after: (client: PoolClient) => Promise<void>;
}

export interface SaleView {
  id: string;
  saleNo: number;
  /** Nom de l'officine, imprimé en tête du ticket. */
  pharmacyName: string;
  createdAt: string;
  createdById: string;
  createdByName: string;
  deviceName: string;
  totalXof: number;
  cashTenderedXof: number | null;
  changeXof: number;
  prescriptionRef: string | null;
  prescriptionValidatedByName: string | null;
  /** Client identifié (vente à crédit ou suivi). */
  customerName: string | null;
  creditApprovedByName: string | null;
  /** Remise exceptionnelle sur le total (ADR-0019) ; totalXof est le net payé. */
  discount: {
    kind: DiscountKind;
    value: number;
    grossXof: number;
    amountXof: number;
    reason: string;
    comment: string | null;
    grantedByName: string;
    approvedByName: string | null;
  } | null;
  lines: {
    lineNo: number;
    productId: string;
    productName: string;
    quantity: number;
    unitPriceXof: number;
    lineTotalXof: number;
    prescriptionRequired: boolean;
    /** Lots sortis (premier périmé, premier sorti). */
    lots: { lotNumber: string; expiresOn: string; quantity: number }[];
  }[];
  payments: { method: PaymentMethod; amountXof: number; reference: string | null }[];
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error };

/**
 * Vente au comptoir (S6a, ADR-0009), avec part à crédit possible (S6b-1, ADR-0012).
 * Tout se fait dans une seule transaction : contrôles, opération au journal, vente, lignes,
 * paiements et sorties de stock. Si un contrôle échoue, rien n'est enregistré.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly perms: PermissionsService,
    private readonly auth: AuthService,
    private readonly accessLog: AccessLogService,
    private readonly pricing: PricingService,
  ) {}

  /**
   * `offline` : vente faite hors-ligne et envoyée plus tard par le poste (ADR-0023). Son heure
   * locale est conservée et le prix encaissé au comptoir fait foi, même s'il a changé depuis.
   */
  async create(
    auth: AuthContext,
    input: SaleInput,
    offline: { at: string; resolution?: SaleResolution } | null = null,
  ): Promise<SaleView> {
    const res = offline?.resolution ?? null;
    const outcome = await this.db.withTenant(
      auth.tenantId,
      async (client): Promise<Outcome<string>> => {
        // Une vente à la fois par officine : numéro de ticket continu, renvoi sans doublon.
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `sale:${auth.tenantId}`,
        ]);
        const already = await client.query<{ created_by: string }>(
          `SELECT created_by FROM sales WHERE id = $1`,
          [input.clientSaleId],
        );
        if (already.rowCount) {
          if (already.rows[0]!.created_by !== auth.userId) {
            throw new ConflictError('Identifiant de vente déjà utilisé');
          }
          return { ok: true, value: input.clientSaleId };
        }

        // Session de caisse de l'auteur, sur ce poste (ADR-0011) ; au back-office, la caisse
        // ouverte choisie par le décideur.
        let cashSessionId: string;
        if (res) {
          const open = await client.query(
            `SELECT id FROM cash_sessions WHERE id = $1 AND status = 'open' FOR SHARE`,
            [res.cashSessionId],
          );
          if (!open.rowCount) throw new ConflictError('Cette caisse n’est plus ouverte');
          cashSessionId = res.cashSessionId;
        } else {
          cashSessionId = await requireOpenCashSession(client, auth);
        }

        // Produits : actifs, au prix affiché.
        const productIds = [...new Set(input.lines.map((l) => l.productId))];
        if (productIds.length !== input.lines.length) {
          throw new ValidationError('Un même produit figure sur deux lignes');
        }
        const { rows: products } = await client.query<{
          id: string;
          name: string;
          sale_price_xof: string;
          regulatory: unknown;
          status: string;
        }>(
          `SELECT id, name, sale_price_xof, regulatory, status FROM products
           WHERE id = ANY($1::uuid[])`,
          [productIds],
        );
        const byId = new Map(products.map((p) => [p.id, p]));
        for (const line of input.lines) {
          const p = byId.get(line.productId);
          if (!p || p.status !== 'active') throw new NotFoundError('Produit inconnu ou archivé');
          const price = Number(p.sale_price_xof);
          if (price !== line.unitPriceXof && !offline) {
            throw new ConflictError(
              `Le prix de « ${p.name} » a changé : ${price} F. Actualisez le panier.`,
            );
          }
        }
        const needsPrescription = (id: string) =>
          regulatorySchema.safeParse(byId.get(id)!.regulatory).data?.prescriptionRequired ?? false;

        // Remise exceptionnelle (ADR-0019) : motif de la liste, droit dédié, et au-delà du seuil
        // une autre personne habilitée valide sur place (identifiant + PIN).
        const gross = saleTotal(input.lines);
        let discount: { amountXof: number; approvedBy: string | null } | null = null;
        if (input.discount) {
          const d = input.discount;
          const settings = await this.pricing.settingsWith(client);
          if (!settings.discountReasons.includes(d.reason)) {
            throw new ValidationError('Motif de remise inconnu : choisissez-le dans la liste');
          }
          let amountXof: number;
          try {
            amountXof = discountAmount(gross, d.kind, d.value);
          } catch (e) {
            throw new ValidationError((e as Error).message);
          }
          let approvedBy: string | null = res ? res.decider.userId : null;
          if (!auth.isOwner && !res) {
            const opts = {
              amountXof,
              defaultSecondApprovalAboveXof: settings.discountAboveXof,
            };
            let decision = await this.perms.check(auth, 'discount_price', 'cancel', opts);
            if (!decision.allowed) {
              decision = await this.perms.check(auth, 'discount_price', 'validate', opts);
            }
            if (!decision.allowed) {
              await this.accessLog.recordWith(client, auth.tenantId, {
                event: 'access.denied',
                userId: auth.userId,
                deviceId: auth.deviceId,
                sessionId: auth.sessionId,
                detail: { module: 'discount_price', reason: decision.reason, amountXof },
              });
              return {
                ok: false,
                error: new ForbiddenError(
                  decision.reason === 'amount_exceeded'
                    ? 'Remise au-delà de ce que votre rôle permet d’accorder'
                    : 'Vous n’avez pas le droit d’accorder une remise',
                ),
              };
            }
            const overPct = amountXof * 100 > settings.discountAbovePct * gross;
            if (decision.requiresSecondApproval || overPct) {
              const result = await this.approver(client, auth, {
                module: 'discount_price',
                approver: d.approver,
                allowSelf: false,
                amountXof,
                missing: new ApprovalRequiredError(
                  `Remise de ${amountXof} F au-delà du seuil : une autre personne habilitée doit valider`,
                  'discount_approval_required',
                ),
                refusedEvent: 'sale.discount_refused',
                noPermission: "Ce compte n'est pas habilité à valider cette remise",
              });
              if (!result.ok) return result;
              approvedBy = result.value;
            }
          }
          discount = { amountXof, approvedBy };
        }
        const total = gross - (discount?.amountXof ?? 0);
        const pay = checkPayments(total, input.payments, input.cashTenderedXof, input.customerId);
        if (pay.problems.length) throw new ValidationError(pay.problems[0]!);

        // Crédit client (ADR-0012) : fiche verrouillée, plafond, sinon validation d'un pharmacien.
        let creditApprovedBy: string | null = null;
        if (input.customerId) {
          const { rows: found } = await client.query<{
            full_name: string;
            credit_limit_xof: string;
            balance: string;
          }>(
            `SELECT c.full_name, c.credit_limit_xof,
                    coalesce((SELECT sum(CASE WHEN e.kind = 'sale' THEN e.amount_xof
                                              ELSE -e.amount_xof END)
                              FROM customer_credit_entries e WHERE e.customer_id = c.id), 0)
                      AS balance
             FROM customers c WHERE c.id = $1 FOR UPDATE OF c`,
            [input.customerId],
          );
          const customer = found[0];
          if (!customer) throw new NotFoundError('Client introuvable');
          if (pay.credit > 0) {
            await this.perms.require(auth, 'customers', 'create');
            const limit = Number(customer.credit_limit_xof);
            const balance = Number(customer.balance);
            if (exceedsLimit(limit, balance, pay.credit)) {
              const available = Math.max(0, limit - balance);
              const result = await this.approver(client, auth, {
                module: 'customers',
                approver: input.creditApprover,
                missing: new ApprovalRequiredError(
                  `Crédit au-delà du plafond de « ${customer.full_name} » (${available} F disponibles) : un pharmacien doit valider`,
                  'credit_approval_required',
                ),
                refusedEvent: 'sale.credit_refused',
                noPermission: "Ce compte n'est pas habilité à valider un dépassement de crédit",
              });
              if (!result.ok) return result;
              creditApprovedBy = result.value;
            }
          }
        }

        // Ordonnance : le caissier habilité valide lui-même, sinon un pharmacien co-signe.
        let validatedBy: string | null = null;
        const prescriptionLines = input.lines.filter((l) => needsPrescription(l.productId));
        if (prescriptionLines.length && res) {
          const can =
            res.decider.isOwner ||
            (await this.perms.check(res.decider, 'sales', 'validate')).allowed;
          if (!can) {
            throw new ForbiddenError(
              'Vente avec ordonnance : seule une personne habilitée à valider les ordonnances peut l’enregistrer',
            );
          }
          validatedBy = res.decider.userId;
        } else if (prescriptionLines.length) {
          const result = await this.approver(client, auth, {
            module: 'sales',
            approver: input.prescription?.approver ?? null,
            missing: new ApprovalRequiredError(
              'Médicament sur ordonnance : un pharmacien doit valider la vente',
            ),
            refusedEvent: 'sale.prescription_refused',
            noPermission: "Ce compte n'est pas habilité à valider les ordonnances",
          });
          if (!result.ok) return result;
          validatedBy = result.value;
        }

        // Stock : verrou par lot (ordre stable), puis répartition premier périmé, premier sorti.
        const { rows: lotRows } = await client.query<{ lot_id: string }>(
          `SELECT id AS lot_id FROM lots WHERE product_id = ANY($1::uuid[]) ORDER BY id`,
          [productIds],
        );
        for (const { lot_id } of lotRows) {
          await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lot_id]);
        }
        const { rows: balances } = await client.query<{
          lot_id: string;
          product_id: string;
          expires_on: Date | string;
          quantity: string;
        }>(
          `SELECT lot_id, product_id, expires_on, quantity FROM lot_balances
           WHERE product_id = ANY($1::uuid[]) AND quantity > 0`,
          [productIds],
        );
        const today = dakarToday();
        const picks: NonNullable<ReturnType<typeof pickFefo>>[] = [];
        for (const line of input.lines) {
          const lots = balances
            .filter((b) => b.product_id === line.productId)
            .map((b) => ({
              lotId: b.lot_id,
              expiresOn:
                typeof b.expires_on === 'string'
                  ? b.expires_on.slice(0, 10)
                  : b.expires_on.toISOString().slice(0, 10),
              quantity: Number(b.quantity),
            }));
          let pick = pickFefo(lots, line.quantity, today);
          const usable = lots
            .filter((l) => l.expiresOn >= today)
            .reduce((s, l) => s + l.quantity, 0);
          const name = byId.get(line.productId)!.name;
          if (!pick && res?.coverShortage) {
            // La boîte a été remise : le manque est couvert sur le lot valide le plus proche.
            const { rows: valid } = await client.query<{ id: string; expires_on: Date | string }>(
              `SELECT id, expires_on FROM lots WHERE product_id = $1 AND expires_on >= $2
               ORDER BY expires_on, id LIMIT 1`,
              [line.productId, today],
            );
            const lot = valid[0];
            if (!lot) {
              throw new ConflictError(
                `Aucun lot valide de « ${name} » : enregistrez d’abord le lot (réception), puis recommencez`,
              );
            }
            const missing = line.quantity - usable;
            await res.coverShortage(client, {
              productId: line.productId,
              productName: name,
              lotId: lot.id,
              missing,
            });
            const existing = lots.find((l) => l.lotId === lot.id);
            if (existing) existing.quantity += missing;
            else
              lots.push({
                lotId: lot.id,
                expiresOn:
                  typeof lot.expires_on === 'string'
                    ? lot.expires_on.slice(0, 10)
                    : lot.expires_on.toISOString().slice(0, 10),
                quantity: missing,
              });
            pick = pickFefo(lots, line.quantity, today);
          }
          if (!pick) {
            throw new StockConflictError(
              `Stock insuffisant pour « ${name} » : ${usable} disponible(s) hors lots périmés`,
            );
          }
          picks.push(pick);
        }

        const op = {
          ...governanceOp(auth, 'sale.create', {
            lines: input.lines.map((l, i) => ({
              productId: l.productId,
              quantity: l.quantity,
              unitPriceXof: l.unitPriceXof,
              lots: picks[i],
            })),
            payments: input.payments,
            cashTenderedXof: input.cashTenderedXof,
            prescriptionRef: input.prescription?.reference ?? null,
            prescriptionValidatedBy: validatedBy,
            customerId: input.customerId,
            creditXof: pay.credit,
            creditApprovedBy,
            discount: input.discount
              ? {
                  kind: input.discount.kind,
                  value: input.discount.value,
                  grossXof: gross,
                  amountXof: discount!.amountXof,
                  reason: input.discount.reason,
                  comment: input.discount.comment ?? null,
                  approvedBy: discount!.approvedBy,
                }
              : null,
          }),
          id: input.clientSaleId,
          cashSessionId,
          amountXof: total,
          ...(offline ? { localTs: offline.at } : {}),
        };
        if (res) {
          // Qui a décidé d'enregistrer la vente hors-ligne figure au journal (ADR-0024).
          op.payload = { ...op.payload, resolvedBy: res.decider.userId };
        }
        await this.journal.appendWith(client, auth.tenantId, op);

        const { rows: seq } = await client.query<{ next: string }>(
          `SELECT coalesce(max(sale_no), 0) + 1 AS next FROM sales`,
        );
        await client.query(
          `INSERT INTO sales (id, tenant_id, sale_no, device_id, total_xof, cash_tendered_xof,
             change_xof, prescription_ref, prescription_validated_by, created_by, cash_session_id,
             customer_id, credit_approved_by, offline_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            op.id,
            auth.tenantId,
            seq[0]!.next,
            auth.deviceId,
            total,
            input.cashTenderedXof,
            pay.change,
            prescriptionLines.length ? (input.prescription?.reference ?? null) : null,
            validatedBy,
            auth.userId,
            cashSessionId,
            input.customerId,
            creditApprovedBy,
            offline?.at ?? null,
          ],
        );
        if (input.discount && discount) {
          await client.query(
            `INSERT INTO sale_discounts (sale_id, tenant_id, kind, value, gross_xof, amount_xof,
               reason, comment, granted_by, approved_by, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              op.id,
              auth.tenantId,
              input.discount.kind,
              input.discount.value,
              gross,
              discount.amountXof,
              input.discount.reason,
              input.discount.comment ?? null,
              auth.userId,
              discount.approvedBy,
              now(),
            ],
          );
        }
        for (const [i, line] of input.lines.entries()) {
          await client.query(
            `INSERT INTO sale_lines (tenant_id, sale_id, line_no, product_id, product_name, quantity,
               unit_price_xof, line_total_xof, prescription_required)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              auth.tenantId,
              op.id,
              i + 1,
              line.productId,
              byId.get(line.productId)!.name,
              line.quantity,
              line.unitPriceXof,
              lineTotal(line),
              needsPrescription(line.productId),
            ],
          );
          for (const pick of picks[i]!) {
            await client.query(
              `INSERT INTO stock_movements (tenant_id, operation_id, lot_id, product_id, type,
                 quantity, created_by)
               VALUES ($1, $2, $3, $4, 'sale', $5, $6)`,
              [auth.tenantId, op.id, pick.lotId, line.productId, -pick.quantity, auth.userId],
            );
          }
        }
        for (const p of input.payments) {
          await client.query(
            `INSERT INTO sale_payments (tenant_id, sale_id, method, amount_xof, reference)
             VALUES ($1, $2, $3, $4, $5)`,
            [auth.tenantId, op.id, p.method, p.amountXof, p.reference],
          );
        }
        if (pay.credit > 0) {
          await client.query(
            `INSERT INTO customer_credit_entries (id, tenant_id, customer_id, kind, amount_xof,
               sale_id, cash_session_id, created_by, created_at)
             VALUES ($1, $2, $3, 'sale', $4, $1, $5, $6, $7)`,
            [op.id, auth.tenantId, input.customerId, pay.credit, cashSessionId, auth.userId, now()],
          );
        }
        if (res) await res.after(client);
        return { ok: true, value: op.id };
      },
    );
    if (!outcome.ok) throw outcome.error;
    return this.get(auth, outcome.value);
  }

  /**
   * Qui valide (ordonnance, dépassement de crédit) : l'auteur s'il en a le droit, sinon un
   * co-signataire habilité, identifié par son code. Chaque refus est journalisé.
   */
  private async approver(
    client: PoolClient,
    auth: AuthContext,
    opts: {
      module: PermissionModule;
      approver: { login: string; secret: string } | null;
      /** Faux : la validation doit venir d'une autre personne, même si l'auteur est habilité. */
      allowSelf?: boolean;
      /** Montant contrôlé contre le plafond du rôle du validateur. */
      amountXof?: number;
      missing: Error;
      refusedEvent: string;
      noPermission: string;
    },
  ): Promise<Outcome<string>> {
    const at = now();
    const amount = opts.amountXof ?? null;
    if (
      opts.allowSelf !== false &&
      (await this.canValidate(client, auth, opts.module, auth.userId, auth.isOwner, at, amount))
    ) {
      return { ok: true, value: auth.userId };
    }
    const approver = opts.approver;
    if (!approver) throw opts.missing;
    const refuse = async (reason: string, message: string): Promise<Outcome<string>> => {
      await this.accessLog.recordWith(client, auth.tenantId, {
        event: opts.refusedEvent,
        userId: auth.userId,
        deviceId: auth.deviceId,
        sessionId: auth.sessionId,
        detail: { approverLogin: approver.login, reason },
      });
      return { ok: false, error: new ForbiddenError(message) };
    };
    const check = await this.auth.verifyCosignerWith(client, approver.login, approver.secret);
    if (!check.ok) {
      return refuse(
        check.reason,
        check.reason === 'locked'
          ? 'Compte du pharmacien verrouillé temporairement'
          : 'Identifiant ou code du pharmacien incorrect',
      );
    }
    if (check.userId === auth.userId) {
      return refuse('self', 'Le pharmacien qui valide doit être une autre personne');
    }
    if (
      !(await this.canValidate(client, auth, opts.module, check.userId, check.isOwner, at, amount))
    ) {
      return refuse('no_permission', opts.noPermission);
    }
    return { ok: true, value: check.userId };
  }

  private async canValidate(
    client: PoolClient,
    auth: AuthContext,
    module: PermissionModule,
    userId: string,
    isOwner: boolean,
    at: Date,
    amountXof: number | null = null,
  ): Promise<boolean> {
    if (isOwner) return true;
    const eff = await this.perms.effectiveWith(client, { userId, isOwner }, at);
    return evaluatePermission(eff.permissions, module, 'validate', {
      now: at,
      deviceId: auth.deviceId,
      activeGroupIds: eff.activeGroups.map((g) => g.id),
      amountXof,
    }).allowed;
  }

  async list(
    auth: AuthContext,
    limit = 50,
    onlyMine = false,
    saleNo: number | null = null,
  ): Promise<SaleView[]> {
    return this.db.withTenant(auth.tenantId, async (client) => {
      const params: unknown[] = [limit];
      const where: string[] = [];
      if (onlyMine) where.push(`created_by = $${params.push(auth.userId)}`);
      if (saleNo !== null) where.push(`sale_no = $${params.push(saleNo)}`);
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM sales ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY sale_no DESC LIMIT $1`,
        params,
      );
      return this.load(
        client,
        rows.map((r) => r.id),
      );
    });
  }

  async get(auth: AuthContext, id: string): Promise<SaleView> {
    const [sale] = await this.db.withTenant(auth.tenantId, (client) => this.load(client, [id]));
    if (!sale) throw new NotFoundError('Vente introuvable');
    return sale;
  }

  private async load(client: PoolClient, ids: string[]): Promise<SaleView[]> {
    if (!ids.length) return [];
    const { rows } = await client.query<{
      id: string;
      sale_no: string;
      pharmacy_name: string;
      created_at: Date;
      created_by: string;
      created_by_name: string;
      device_name: string;
      total_xof: string;
      cash_tendered_xof: string | null;
      change_xof: string;
      prescription_ref: string | null;
      validated_by_name: string | null;
      customer_name: string | null;
      credit_approved_by_name: string | null;
    }>(
      `SELECT s.id, s.sale_no, t.name AS pharmacy_name, s.created_at, s.created_by, u.full_name AS created_by_name,
              d.name AS device_name, s.total_xof, s.cash_tendered_xof, s.change_xof,
              s.prescription_ref, v.full_name AS validated_by_name,
              c.full_name AS customer_name, ca.full_name AS credit_approved_by_name
       FROM sales s
       JOIN tenants t ON t.id = s.tenant_id
       JOIN users u ON u.id = s.created_by
       JOIN devices d ON d.id = s.device_id
       LEFT JOIN users v ON v.id = s.prescription_validated_by
       LEFT JOIN customers c ON c.id = s.customer_id
       LEFT JOIN users ca ON ca.id = s.credit_approved_by
       WHERE s.id = ANY($1::uuid[])
       ORDER BY s.sale_no DESC`,
      [ids],
    );
    const { rows: lines } = await client.query<{
      sale_id: string;
      line_no: number;
      product_id: string;
      product_name: string;
      quantity: number;
      unit_price_xof: string;
      line_total_xof: string;
      prescription_required: boolean;
    }>(`SELECT * FROM sale_lines WHERE sale_id = ANY($1::uuid[]) ORDER BY line_no`, [ids]);
    const { rows: lots } = await client.query<{
      operation_id: string;
      product_id: string;
      lot_number: string;
      expires_on: Date | string;
      quantity: number;
    }>(
      `SELECT m.operation_id, m.product_id, l.lot_number, l.expires_on, m.quantity
       FROM stock_movements m JOIN lots l ON l.id = m.lot_id
       WHERE m.operation_id = ANY($1::uuid[]) AND m.type = 'sale'
       ORDER BY l.expires_on`,
      [ids],
    );
    const { rows: payments } = await client.query<{
      sale_id: string;
      method: PaymentMethod;
      amount_xof: string;
      reference: string | null;
    }>(
      `SELECT sale_id, method, amount_xof, reference FROM sale_payments_effective
       WHERE sale_id = ANY($1::uuid[])
       ORDER BY array_position(ARRAY['cash','wave','orange_money','card','credit'], method)`,
      [ids],
    );
    const { rows: discounts } = await client.query<{
      sale_id: string;
      kind: DiscountKind;
      value: string;
      gross_xof: string;
      amount_xof: string;
      reason: string;
      comment: string | null;
      granted_by_name: string;
      approved_by_name: string | null;
    }>(
      `SELECT sd.sale_id, sd.kind, sd.value, sd.gross_xof, sd.amount_xof, sd.reason, sd.comment,
              g.full_name AS granted_by_name, a.full_name AS approved_by_name
       FROM sale_discounts sd
       JOIN users g ON g.id = sd.granted_by
       LEFT JOIN users a ON a.id = sd.approved_by
       WHERE sd.sale_id = ANY($1::uuid[])`,
      [ids],
    );
    const discountOf = (saleId: string): SaleView['discount'] => {
      const d = discounts.find((x) => x.sale_id === saleId);
      return d
        ? {
            kind: d.kind,
            value: Number(d.value),
            grossXof: Number(d.gross_xof),
            amountXof: Number(d.amount_xof),
            reason: d.reason,
            comment: d.comment,
            grantedByName: d.granted_by_name,
            approvedByName: d.approved_by_name,
          }
        : null;
    };
    const day = (d: Date | string) =>
      typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
    return rows.map((s) => ({
      id: s.id,
      saleNo: Number(s.sale_no),
      pharmacyName: s.pharmacy_name,
      createdAt: s.created_at.toISOString(),
      createdById: s.created_by,
      createdByName: s.created_by_name,
      deviceName: s.device_name,
      totalXof: Number(s.total_xof),
      cashTenderedXof: s.cash_tendered_xof === null ? null : Number(s.cash_tendered_xof),
      changeXof: Number(s.change_xof),
      prescriptionRef: s.prescription_ref,
      prescriptionValidatedByName: s.validated_by_name,
      customerName: s.customer_name,
      creditApprovedByName: s.credit_approved_by_name,
      discount: discountOf(s.id),
      lines: lines
        .filter((l) => l.sale_id === s.id)
        .map((l) => ({
          lineNo: l.line_no,
          productId: l.product_id,
          productName: l.product_name,
          quantity: l.quantity,
          unitPriceXof: Number(l.unit_price_xof),
          lineTotalXof: Number(l.line_total_xof),
          prescriptionRequired: l.prescription_required,
          lots: lots
            .filter((m) => m.operation_id === s.id && m.product_id === l.product_id)
            .map((m) => ({
              lotNumber: m.lot_number,
              expiresOn: day(m.expires_on),
              quantity: -m.quantity,
            })),
        })),
      payments: payments
        .filter((p) => p.sale_id === s.id)
        .map((p) => ({
          method: p.method,
          amountXof: Number(p.amount_xof),
          reference: p.reference,
        })),
    }));
  }
}
