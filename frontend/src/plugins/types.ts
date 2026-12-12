import type { ComponentType } from 'react';

export type PluginCategory =
  | 'sales'
  | 'inventory'
  | 'finance'
  | 'tax'
  | 'logistics'
  | 'integrations'
  | 'productivity'
  | 'other';

export type PluginStatus = 'available' | 'installed' | 'active' | 'disabled';

export type PluginHistoryEventType =
  | 'installed'
  | 'updated'
  | 'activated'
  | 'deactivated'
  | 'configured'
  | 'uninstalled';

export interface PluginDependencyItem {
  pluginKey: string;
  minVersion?: string;
  optional?: boolean;
  satisfied: boolean;
  active: boolean;
  installed_version: string | null;
}

export interface PluginPermissionRequest {
  permissionKey: string;
  reason: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'secret';
  required?: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: string | number | boolean;
  options?: Array<{ value: string; label: string }>;
}

export interface PluginExtensions {
  routes: Array<{ method: string; path: string; permission: string }>;
  services: string[];
  scheduledTasks: Array<{ key: string; schedule: string; description: string }>;
  uiSlots: Array<{ slot: string; label: string; path: string; permission?: string }>;
}

export interface PluginCatalogItem {
  key: string;
  name: string;
  version: string;
  description: string;
  category: PluginCategory;
  icon: string;
  developer: string;
  erp_compatibility: string;
  compatible: boolean;
  capabilities: string[];
  dependencies: PluginDependencyItem[];
  required_permissions: PluginPermissionRequest[];
  config_schema: PluginConfigField[];
  extensions: PluginExtensions;
  status: PluginStatus;
  installed_version: string | null;
  granted_permissions: string[];
  installed_at: string | null;
  activated_at: string | null;
  deactivated_at: string | null;
  has_config: boolean;
  /** false = paquete subido: queda registrado pero el ERP no ejecuta su código. */
  runs_code?: boolean;
}

export interface PluginDependentItem {
  key: string;
  name: string;
  status: PluginStatus;
  optional: boolean;
}

export interface PluginHistoryEntry {
  id: string;
  event_type: PluginHistoryEventType;
  from_version: string | null;
  to_version: string | null;
  details: Record<string, unknown>;
  actor_name: string;
  created_at: string;
}

export interface PluginDetail extends PluginCatalogItem {
  config: Record<string, unknown>;
  dependents: PluginDependentItem[];
  history: PluginHistoryEntry[];
}

export type PluginScanStatus = 'accepted' | 'rejected' | 'quarantined';
export type PluginScanCheckStatus = 'passed' | 'warning' | 'failed';
export type PluginFindingSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface PluginScanCheck {
  step: string;
  label: string;
  status: PluginScanCheckStatus;
  detail: string;
}

export interface PluginScanFinding {
  code: string;
  severity: PluginFindingSeverity;
  category: string;
  message: string;
}

export interface PluginSubmissionItem {
  id: string;
  file_name: string;
  file_size: number;
  sha256: string;
  plugin_key: string | null;
  plugin_name: string | null;
  plugin_version: string | null;
  status: PluginScanStatus;
  summary: string;
  checks: PluginScanCheck[];
  findings: PluginScanFinding[];
  submitted_by_name: string;
  created_at: string;
}

export interface PluginsOverviewResponse {
  erp_version: string;
  summary: {
    catalog_count: number;
    installed_count: number;
    active_count: number;
  };
  catalog: PluginCatalogItem[];
  installed: PluginCatalogItem[];
  submissions: PluginSubmissionItem[];
}

export const PLUGIN_SCAN_STATUS_LABELS: Record<PluginScanStatus, string> = {
  accepted: 'Aceptado',
  rejected: 'Rechazado (errores)',
  quarantined: 'Bloqueado (amenaza)',
};

export const PLUGIN_SEVERITY_LABELS: Record<PluginFindingSeverity, string> = {
  critical: 'Crítica',
  high: 'Alta',
  medium: 'Media',
  low: 'Baja',
};

export const PLUGIN_CATEGORY_LABELS: Record<PluginCategory, string> = {
  sales: 'Ventas y POS',
  inventory: 'Inventario y bodega',
  finance: 'Finanzas y contabilidad',
  tax: 'Tributación y SRI',
  logistics: 'Logística e importaciones',
  integrations: 'Integraciones',
  productivity: 'Productividad',
  other: 'Otros',
};

export const PLUGIN_STATUS_LABELS: Record<PluginStatus, string> = {
  available: 'Disponible',
  installed: 'Instalado',
  active: 'Activo',
  disabled: 'Desactivado',
};

export const PLUGIN_HISTORY_LABELS: Record<PluginHistoryEventType, string> = {
  installed: 'Instalado',
  updated: 'Actualizado',
  activated: 'Activado',
  deactivated: 'Desactivado',
  configured: 'Configuración guardada',
  uninstalled: 'Desinstalado',
};

/**
 * Registro desacoplado de componentes visuales para slots autorizados de plugins futuros.
 * Permite montar extensiones UI sin modificar las páginas esenciales del ERP.
 */
export interface FrontendPluginSlotEntry {
  pluginKey: string;
  slot: string;
  label: string;
  permission?: string;
  Component: ComponentType<Record<string, unknown>>;
}

const uiSlotRegistry = new Map<string, FrontendPluginSlotEntry[]>();

export function registerPluginUiSlot(entry: FrontendPluginSlotEntry): void {
  const current = uiSlotRegistry.get(entry.slot) ?? [];
  if (current.some((item) => item.pluginKey === entry.pluginKey && item.label === entry.label)) return;
  uiSlotRegistry.set(entry.slot, [...current, entry]);
}

export function getPluginUiSlots(
  slot: string,
  activePluginKeys: string[],
  userPermissions: string[] = [],
  isAdmin = false,
): FrontendPluginSlotEntry[] {
  const entries = uiSlotRegistry.get(slot) ?? [];
  return entries.filter((entry) => {
    if (!activePluginKeys.includes(entry.pluginKey)) return false;
    if (!entry.permission || isAdmin) return true;
    return userPermissions.includes(entry.permission);
  });
}
