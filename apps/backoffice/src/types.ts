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
