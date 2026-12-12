/**
 * Versión actual del núcleo del ERP para validar compatibilidad de plugins.
 * Se puede sobrescribir por entorno si se versionan despliegues específicos.
 */
export const ERP_CORE_VERSION = process.env.ERP_CORE_VERSION || '1.0.0';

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

export interface PluginDependency {
  pluginKey: string;
  minVersion?: string;
  optional?: boolean;
}

export interface PluginPermissionRequest {
  permissionKey: string;
  reason: string;
}

export type PluginConfigFieldType =
  'text' | 'number' | 'boolean' | 'select' | 'secret';

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginConfigFieldType;
  required?: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: string | number | boolean;
  options?: Array<{ value: string; label: string }>;
}

export interface PluginRouteRegistration {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  permission: string;
}

export interface PluginScheduledTaskRegistration {
  key: string;
  schedule: string;
  description: string;
}

export interface PluginUiSlotRegistration {
  slot: string;
  label: string;
  path: string;
  permission?: string;
}

export interface PluginExtensionPoints {
  routes: PluginRouteRegistration[];
  services: string[];
  scheduledTasks: PluginScheduledTaskRegistration[];
  uiSlots: PluginUiSlotRegistration[];
}

/**
 * Interfaz controlada mediante la cual un plugin interactúa con el núcleo del ERP.
 * Garantiza aislamiento por empresa y verificación estricta de permisos aprobados.
 */
export interface ErpCoreBridge {
  readonly coreVersion: string;
  readonly companyId: string;
  readonly actorId: string;
  readonly pluginKey: string;
  readonly grantedPermissions: ReadonlyArray<string>;
  hasPermission(permission: string): boolean;
  assertPermission(permission: string): void;
  getConfig(): Promise<Record<string, unknown>>;
  logEvent(action: string, details?: Record<string, unknown>): Promise<void>;
}

export interface ErpPluginLifecycle {
  onInstall?(bridge: ErpCoreBridge): Promise<void> | void;
  onActivate?(bridge: ErpCoreBridge): Promise<void> | void;
  onDeactivate?(bridge: ErpCoreBridge): Promise<void> | void;
  onUninstall?(bridge: ErpCoreBridge): Promise<void> | void;
}

/**
 * Manifiesto formal de cada plugin desacoplado del ERP Core.
 */
export interface PluginManifest {
  key: string;
  name: string;
  version: string;
  description: string;
  category: PluginCategory;
  icon: string;
  developer: string;
  erpCompatibility: string;
  capabilities: string[];
  dependencies: PluginDependency[];
  requiredPermissions: PluginPermissionRequest[];
  configSchema: PluginConfigField[];
  extensions: PluginExtensionPoints;
  lifecycle?: ErpPluginLifecycle;
}
