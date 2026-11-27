export type WorkshopRole = 'technician' | 'engineer' | 'admin' | 'super_admin';

export interface WorkshopOperatorUser {
  id: string;
  name: string;
  email: string;
  role: WorkshopRole;
  isDefaultPassword?: boolean;
}

export interface WebAuthState {
  user: WorkshopOperatorUser;
}

const AUTH_STORAGE_KEY = 'ivlmf_local_operator_v1';

const PRESET_PROFILES: Record<WorkshopRole, WorkshopOperatorUser> = {
  technician: {
    id: 'op-tech-01',
    name: 'Workshop Technician',
    email: 'technician@trixt-workshop.local',
    role: 'technician',
  },
  engineer: {
    id: 'op-eng-01',
    name: 'Maintenance Engineer',
    email: 'engineer@trixt-workshop.local',
    role: 'engineer',
  },
  admin: {
    id: 'op-adm-01',
    name: 'System Administrator',
    email: 'admin@trixt-workshop.local',
    role: 'admin',
  },
  super_admin: {
    id: 'op-sup-01',
    name: 'Lead Edge Supervisor',
    email: 'supervisor@trixt-workshop.local',
    role: 'super_admin',
  },
};

const listeners = new Set<() => void>();

export function getWebAuthState(): WebAuthState {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return { user: PRESET_PROFILES.engineer };
    const parsed = JSON.parse(raw) as WorkshopOperatorUser;
    return { user: parsed };
  } catch {
    return { user: PRESET_PROFILES.engineer };
  }
}

export function subscribeWebAuth(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export async function initializeWebAuth(): Promise<void> {
  if (!localStorage.getItem(AUTH_STORAGE_KEY)) {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(PRESET_PROFILES.engineer));
  }
}

export function switchOperatorRole(role: WorkshopRole): void {
  const next = PRESET_PROFILES[role];
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(next));
  for (const fn of listeners) fn();
}

export function formatRoleLabel(role?: WorkshopRole): string {
  switch (role) {
    case 'super_admin':
      return 'Supervisor';
    case 'admin':
      return 'System Admin';
    case 'engineer':
      return 'Engineer';
    default:
      return 'Technician';
  }
}

export function isAdminOrSuperAdmin(role?: WorkshopRole): boolean {
  return role === 'admin' || role === 'super_admin';
}
