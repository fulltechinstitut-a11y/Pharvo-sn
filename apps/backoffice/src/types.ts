import type {
  PermissionAction,
  PermissionGrant,
  PermissionModule,
  PermissionScope,
} from '@pharvo/domain';

export type MfaState = 'none' | 'required' | 'enrollment_required';

export interface LoginResult {
  token: string;
  expiresAt: string;
  mfa: MfaState;
  user: { id: string; fullName: string; login: string; isOwner: boolean };
}

export interface Me {
  id: string;
  fullName: string;
  login: string;
  isOwner: boolean;
  mfaEnrolled: boolean;
  mfaVerified: boolean;
  /** Mot de passe donné par quelqu'un d'autre : à remplacer avant d'entrer (ADR-0017). */
  mustChangePassword?: boolean;
  /** Adresse vérifiée ; null tant que la personne ne l'a pas ajoutée. */
  email?: string | null;
}

export interface EffectivePermissions {
  isOwner: boolean;
  roles: { id: string; name: string }[];
  activeGroups: { id: string; name: string; isLead: boolean }[];
  permissions: PermissionGrant[];
}

export interface User {
  id: string;
  fullName: string;
  login: string;
  isOwner: boolean;
  status: 'active' | 'suspended' | 'disabled';
  hasPin: boolean;
  mfaEnabled: boolean;
  createdAt: string;
}

export interface Device {
  id: string;
  name: string;
  kind: 'pos' | 'backoffice';
  status: 'active' | 'revoked';
  createdAt: string;
}

export interface Group {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  status: 'active' | 'archived';
  activeMembers: number;
  createdAt: string;
}

export interface Membership {
  id: string;
  groupId: string;
  userId: string;
  userFullName: string;
  jobFunction: string | null;
  isLead: boolean;
  replacesUserId: string | null;
  startsAt: string;
  endsAt: string | null;
  endReason: string | null;
}

export interface Role {
  id: string;
  templateKey: string | null;
  name: string;
  description: string | null;
  permissions: PermissionGrant[];
  version: number;
  status: 'active' | 'archived';
  activeAssignments: number;
  updatedAt: string;
}

export interface RoleTemplate {
  key: string;
  name: string;
  description: string;
  delegable: { module: PermissionModule; action: PermissionAction }[];
}

export interface Assignment {
  id: string;
  userId: string;
  userFullName: string;
  roleId: string;
  roleName: string;
  startsAt: string;
  endsAt: string | null;
  endReason: string | null;
}

export interface JournalOperation {
  id: string;
  seq: number;
  type: string;
  authorId: string;
  deviceId: string;
  serverTs: string;
  reason: string | null;
  payload: Record<string, unknown>;
}

export interface AccessLogRow {
  id: number;
  at: string;
  event: string;
  userId: string | null;
  deviceId: string | null;
  ip: string | null;
  detail: Record<string, unknown>;
}

export type { PermissionAction, PermissionGrant, PermissionModule, PermissionScope };

// --- Catalogue et stock (S4, F-01, F-08) ---

export type ExpiryStatus = 'ok' | 'soon' | 'expired';

/** Rayon de rangement (ADR-0031). */
export interface Aisle {
  id: string;
  name: string;
  description: string | null;
  placement: string | null;
  status: 'active' | 'archived';
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Family {
  id: string;
  name: string;
  status: 'active' | 'archived';
  productCount: number;
}

export interface Regulatory {
  prescriptionRequired: boolean;
  list: string | null;
  notes: string | null;
}

export interface Product {
  id: string;
  name: string;
  presentation: string | null;
  /** Emplacement physique (zone d’inventaire). */
  location: string | null;
  /** Rayon et position facultative (étagère, niveau, emplacement). */
  aisleId: string | null;
  aisleName: string | null;
  aisleStatus: 'active' | 'archived' | null;
  shelf: string | null;
  shelfLevel: string | null;
  slot: string | null;
  familyId: string | null;
  familyName: string | null;
  salePriceXof: number;
  minStock: number;
  maxStock: number | null;
  regulatory: Regulatory;
  status: 'active' | 'archived';
  version: number;
  barcodes: string[];
  stock: {
    total: number;
    usable: number;
    expired: number;
    expiringSoon: number;
    nearestExpiry: string | null;
  };
  alerts: { lowStock: boolean; overStock: boolean; expiringSoon: boolean; expired: boolean };
  updatedAt: string;
}

export interface Lot {
  id: string;
  lotNumber: string;
  expiresOn: string;
  quantity: number;
  expiry: ExpiryStatus;
  purchasePriceXof: number | null;
  supplierName: string | null;
  receptionRef: string | null;
  createdAt: string;
  createdByName: string;
}

export interface ProductDetail extends Product {
  lots: Lot[];
}

export interface ProductHistoryEntry {
  at: string;
  operationId: string;
  type: string;
  authorName: string;
  reason: string | null;
  detail: Record<string, unknown>;
}

export interface Movement {
  id: string;
  operationId: string;
  at: string;
  type: string;
  quantity: number;
  productId: string;
  productName: string;
  lotId: string;
  lotNumber: string;
  expiresOn: string;
  authorName: string;
  reason: string | null;
}

export interface StockOverview {
  today: string;
  warningDays: number;
  activeProducts: number;
  lowStockProducts: number;
  overStockProducts: number;
  expiringLots: number;
  expiredLots: number;
  alertLots: {
    productId: string;
    productName: string;
    lotId: string;
    lotNumber: string;
    expiresOn: string;
    quantity: number;
    expiry: ExpiryStatus;
  }[];
}

// --- Réceptions et fournisseurs (S5) ----------------------------------------------------------

export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  status: 'active' | 'archived';
  version: number;
  receptionCount: number;
  lastReceptionAt: string | null;
}

export type ReceptionStatus = 'draft' | 'validated' | 'cancelled';

export interface ReceptionGaps {
  accepted: number;
  shortage: number;
  surplus: number;
  damaged: number;
}

export interface ReceptionTotals {
  lines: number;
  expected: number;
  received: number;
  accepted: number;
  damaged: number;
  shortage: number;
  surplus: number;
  linesWithGap: number;
  acceptedValueXof: number;
  linesWithoutPrice: number;
}

export interface ReceptionLine {
  id: string;
  lineNo: number;
  productId: string;
  productName: string;
  productPresentation: string | null;
  expectedQty: number;
  receivedQty: number;
  damagedQty: number;
  lotNumber: string | null;
  expiresOn: string | null;
  purchasePriceXof: number | null;
  lotId: string | null;
  gaps: ReceptionGaps;
  problems: string[];
}

export interface ReceptionSummary {
  id: string;
  supplierId: string;
  supplierName: string;
  deliveryRef: string;
  documentDate: string;
  notes: string | null;
  status: ReceptionStatus;
  version: number;
  createdAt: string;
  createdByName: string;
  updatedAt: string;
  validatedAt: string | null;
  validatedByName: string | null;
  validationOperationId: string | null;
  acceptedValueXof: number | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  totals: ReceptionTotals;
}

export interface ReceptionDetail extends ReceptionSummary {
  pharmacyName: string;
  lines: ReceptionLine[];
  ready: boolean;
}

export interface SupplierReturn {
  id: string;
  supplierId: string;
  supplierName: string;
  returnRef: string | null;
  reason: string;
  operationId: string;
  createdAt: string;
  createdByName: string;
  lines: {
    lotId: string;
    lotNumber: string;
    expiresOn: string;
    productId: string;
    productName: string;
    quantity: number;
  }[];
}
