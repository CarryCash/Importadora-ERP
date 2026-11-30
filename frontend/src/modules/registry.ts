import {
  BookOpen,
  Building2,
  Calculator,
  ClipboardList,
  Factory,
  FileText,
  Landmark,
  LayoutDashboard,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  Ship,
  ShoppingCart,
  Store,
  Truck,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';

/*
 * Registro de módulos del ERP (decisión D10).
 *
 * Fuente única de verdad sobre qué módulos existen, a qué familia pertenecen,
 * qué rutas tienen y quién puede verlos. El menú lateral se genera a partir de
 * aquí; el Setup empresarial y la activación por empresa también lo usarán.
 *
 * Agregar un módulo = agregar una entrada. Los módulos de la visión que aún no
 * existen (Contabilidad, Nómina, SRI…) se registran como 'planned': forman parte
 * del mapa del producto pero no aparecen en el menú ni prometen funciones.
 *
 * Familias según docs/ERP_Ecuador_especificacion_maestra.md.
 */

export type ModuleFamily =
  'home' | 'business' | 'operations' | 'ecuador' | 'platform' | 'ecosystem';

export const FAMILY_LABELS: Record<ModuleFamily, string> = {
  home: 'Inicio',
  business: 'Gestión empresarial',
  operations: 'Operaciones',
  ecuador: 'Localización Ecuador',
  platform: 'Administración',
  ecosystem: 'Ecosistema',
};

/** Orden en el que se muestran las familias en el menú. */
export const FAMILY_ORDER: ModuleFamily[] = [
  'home',
  'business',
  'operations',
  'ecuador',
  'platform',
  'ecosystem',
];

export type ModuleStatus = 'available' | 'in_development' | 'planned';

export interface ModuleLink {
  label: string;
  path: string;
}

export interface ModuleAccess {
  /** Visible con cualquiera de estos permisos. */
  anyPermission?: string[];
  /** Solo roles administradores (admin / erp_admin), sin importar permisos. */
  adminOnly?: boolean;
}

export interface ErpModule {
  /** Clave estable. Coincide con `enabledModules` de la configuración de empresa. */
  id: string;
  name: string;
  family: ModuleFamily;
  icon: LucideIcon;
  /** Ruta principal del módulo. */
  path: string;
  /** Secciones mostradas como submenú. */
  children?: ModuleLink[];
  /** Otros prefijos de URL que marcan el módulo como activo en el menú. */
  activePrefixes?: string[];
  access: ModuleAccess;
  status: ModuleStatus;
  /** Siempre activo para la empresa (no se puede desactivar en Configuración). */
  alwaysEnabled?: boolean;
}

const LOGISTICS_PERMISSIONS = [
  'logistics.read',
  'receiving.read',
  'storage.read',
  'dispatch.read',
  'dispatch.manage',
  'dispatch.pick',
  'dispatch.pack',
  'dispatch.confirm',
  'transfers.read',
  'transfers.request',
  'transfers.approve',
  'transfers.ship',
  'transfers.receive',
  'transfers.cancel',
  'tms.read',
  'tms.manage',
  'tms.dispatch',
  'tms.delivery',
  'tms.finance',
  'tms.incidents',
  'returns.read',
  'returns.manage',
  'returns.receive',
  'returns.resolve',
  'logistics_inventory.read',
  'logistics_inventory.count',
  'logistics_inventory.reconcile',
  'imports.logistics.read',
  'imports.logistics.manage',
  'exports.logistics.read',
  'exports.logistics.manage',
  'logistics_quality.read',
  'logistics_quality.manage',
  'logistics_costs.read',
  'logistics_costs.manage',
  'logistics_control.read',
  'logistics_incidents.manage',
  'logistics_assets.manage',
  'logistics_services.manage',
  'logistics_automation.manage',
  'logistics_docks.manage',
];

export const MODULES: ErpModule[] = [
  // ── Inicio ───────────────────────────────────────────────────────────
  {
    id: 'dashboard',
    name: 'Inicio',
    family: 'home',
    icon: LayoutDashboard,
    path: '/dashboard',
    access: { anyPermission: ['dashboard.read'] },
    status: 'available',
    alwaysEnabled: true,
  },

  // ── Gestión empresarial ──────────────────────────────────────────────
  // El POS es una aplicación aparte (/pos, con su propio login): no aparece en este menú.
  // Ventas (el carrito de mostrador del back-office) se retiró: todas las ventas pasan por el POS
  // y el administrador las controla aquí, en Cajas y turnos.
  {
    id: 'cash_registers',
    name: 'Cajas y turnos',
    family: 'business',
    icon: Store,
    path: '/cash-registers',
    access: { anyPermission: ['pos.reports', 'pos.terminals'] },
    status: 'available',
    alwaysEnabled: true, // módulo central: no depende de la lista de módulos de la empresa
  },
  {
    id: 'customers',
    name: 'Clientes',
    family: 'business',
    icon: Users,
    path: '/customers',
    access: { anyPermission: ['customers.read'] },
    status: 'available',
  },
  {
    id: 'products',
    name: 'Productos',
    family: 'business',
    icon: Package,
    path: '/products',
    access: { anyPermission: ['products.read'] },
    status: 'available',
  },
  {
    id: 'inventory',
    name: 'Inventario',
    family: 'business',
    icon: ClipboardList,
    path: '/inventory',
    access: { anyPermission: ['inventory.read'] },
    status: 'available',
  },
  {
    id: 'suppliers',
    name: 'Proveedores',
    family: 'business',
    icon: Factory,
    path: '/suppliers',
    // Sin "Evaluación y riesgos" ni "Análisis" (retiradas, ver RETIRED_ROUTES). Categorías se usa
    // en el alta de proveedores y Configuración tiene la política de aprobación: se quedan.
    children: [
      { label: 'Resumen', path: '/suppliers' },
      { label: 'Nacionales', path: '/suppliers/national' },
      { label: 'Del exterior', path: '/suppliers/international' },
      { label: 'Aprobaciones', path: '/suppliers/approvals' },
      { label: 'Documentos', path: '/suppliers/documents' },
      { label: 'Categorías', path: '/suppliers/categories' },
      { label: 'Configuración', path: '/suppliers/settings' },
    ],
    access: { anyPermission: ['suppliers.read'] },
    status: 'available',
  },
  {
    id: 'finance',
    name: 'Finanzas',
    family: 'business',
    icon: Landmark,
    path: '/finance',
    access: { anyPermission: ['finance.read'] },
    status: 'available',
  },
  {
    id: 'treasury',
    name: 'Tesorería',
    family: 'business',
    icon: Receipt,
    path: '/treasury',
    access: { anyPermission: ['treasury.read'] },
    status: 'planned', // Etapa 4
  },
  {
    id: 'accounting',
    name: 'Contabilidad',
    family: 'business',
    icon: BookOpen,
    path: '/accounting',
    access: { anyPermission: ['accounting.read'] },
    status: 'planned', // Etapa 5
  },
  {
    id: 'hr',
    name: 'RR. HH. y nómina',
    family: 'business',
    icon: UserCog,
    path: '/hr',
    access: { anyPermission: ['hr.read'] },
    status: 'planned', // Etapa 6
  },

  // ── Operaciones ──────────────────────────────────────────────────────
  {
    // Antes "Logística" con 14 secciones. Una importadora/distribuidora necesita la bodega:
    // recibir, ubicar, despachar y transferir. Transporte (TMS), muelles, centro de control,
    // exportaciones, calidad y costos logísticos quedan retirados (RETIRED_ROUTES).
    id: 'logistics',
    name: 'Bodega',
    family: 'operations',
    icon: Truck,
    path: '/receiving',
    children: [
      { label: 'Recepción', path: '/receiving' },
      { label: 'Almacenamiento', path: '/storage' },
      { label: 'Despacho', path: '/dispatch' },
      { label: 'Transferencias', path: '/transfers' },
      { label: 'Bodegas y ubicaciones', path: '/logistics/configuration' },
    ],
    activePrefixes: ['/receiving', '/storage', '/dispatch', '/transfers', '/logistics/configuration'],
    access: { anyPermission: LOGISTICS_PERMISSIONS },
    status: 'available',
  },
  {
    id: 'imports',
    name: 'Importaciones',
    family: 'operations',
    icon: Ship,
    path: '/imports',
    children: [
      { label: 'Pedidos y costeo', path: '/imports' },
      { label: 'Embarques y aduana', path: '/logistics/imports' },
    ],
    activePrefixes: ['/logistics/imports'],
    access: {
      anyPermission: [
        'imports.read',
        'imports.write',
        'imports.receive',
        'imports.logistics.read',
        'imports.logistics.manage',
      ],
    },
    status: 'available',
  },
  {
    id: 'purchasing',
    name: 'Compras',
    family: 'operations',
    icon: ShoppingCart,
    path: '/purchasing',
    access: { anyPermission: ['purchasing.read'] },
    status: 'planned',
  },

  // ── Localización Ecuador (al final del roadmap, D14) ─────────────────
  {
    id: 'sri',
    name: 'SRI y comprobantes electrónicos',
    family: 'ecuador',
    icon: FileText,
    path: '/sri',
    access: { anyPermission: ['sri.read'] },
    status: 'planned', // Etapa 8
  },
  {
    id: 'tax',
    name: 'Parámetros tributarios',
    family: 'ecuador',
    icon: Calculator,
    path: '/tax',
    access: { anyPermission: ['tax.parameters'] },
    status: 'available', // tasas con vigencia editables por el admin (D15); el motor completo llega en la Etapa 8
    alwaysEnabled: true,
  },

  // ── Administración ───────────────────────────────────────────────────
  {
    // Usuarios y Seguridad eran dos entradas sobre lo mismo; ahora es una con dos secciones.
    id: 'users',
    name: 'Usuarios y permisos',
    family: 'platform',
    icon: ShieldCheck,
    path: '/users',
    children: [
      { label: 'Equipo', path: '/users' },
      { label: 'Accesos y auditoría', path: '/security' },
    ],
    activePrefixes: ['/security'],
    access: { anyPermission: ['users.read'] },
    status: 'available',
    alwaysEnabled: true,
  },
  {
    // Datos tributarios, sucursales y formas de pago: los configura el admin (D22).
    id: 'company',
    name: 'Empresa',
    family: 'platform',
    icon: Building2,
    path: '/company',
    access: { anyPermission: ['settings.manage'] },
    status: 'available',
    alwaysEnabled: true,
  },
  {
    id: 'settings',
    name: 'Configuración',
    family: 'platform',
    icon: Settings,
    path: '/settings',
    access: { adminOnly: true },
    status: 'available',
    alwaysEnabled: true,
  },
];

// ── Reglas de acceso ───────────────────────────────────────────────────

interface AccessUser {
  role?: string;
  roles?: string[];
  permissions?: string[];
}

const ADMIN_ROLES = ['admin', 'erp_admin'];

export function isAdmin(user: AccessUser) {
  return user.role === 'admin' || Boolean(user.roles?.some((role) => ADMIN_ROLES.includes(role)));
}

/**
 * ¿Puede este usuario ver el módulo? Reproduce las reglas que tenía el menú:
 * - adminOnly: solo admin/erp_admin.
 * - rol 'admin': ve todos los demás módulos.
 * - el resto: necesita alguno de los permisos del módulo. Si la sesión no trae
 *   lista de permisos (sesiones antiguas), solo se muestra el Dashboard.
 */
export function canAccessModule(module: ErpModule, user: AccessUser | null) {
  if (!user) return false;
  if (module.access.adminOnly) return isAdmin(user);
  if (user.role === 'admin') return true;
  if (!user.permissions) return module.id === 'dashboard';
  return Boolean(
    module.access.anyPermission?.some((permission) => user.permissions!.includes(permission)),
  );
}

/** ¿Está el módulo activado para la empresa (Configuración → módulos)? */
export function isModuleEnabled(module: ErpModule, enabledModules: string[]) {
  return Boolean(module.alwaysEnabled) || enabledModules.includes(module.id);
}

/** Módulos que se muestran en el menú para este usuario y empresa. */
export function navigationModules(user: AccessUser | null, enabledModules: string[]) {
  return MODULES.filter(
    (module) =>
      module.status === 'available' &&
      canAccessModule(module, user) &&
      isModuleEnabled(module, enabledModules),
  );
}

/**
 * Pantallas retiradas del ERP (limpieza del 2026-11-29, aprobada por el propietario).
 * No aparecen en el menú ni en el buscador y su URL muestra un aviso. El código y los
 * datos se conservan: para recuperar una pantalla basta quitarla de esta lista.
 */
export const RETIRED_ROUTES: Array<{ path: string; name: string; reason: string }> = [
  { path: '/logistics', name: 'Panel de operaciones logísticas', reason: 'Los contenedores se siguen en Importaciones → Embarques y aduana.' },
  { path: '/tms', name: 'Transporte y distribución (TMS)', reason: 'Es de un operador logístico; la entrega sale desde Bodega → Despacho.' },
  { path: '/logistics/control', name: 'Centro de control logístico', reason: 'Duplicaba indicadores del Inicio.' },
  { path: '/logistics/docks', name: 'Citas y muelles', reason: 'Es de un centro de distribución grande.' },
  { path: '/logistics/exports', name: 'Exportaciones', reason: 'La empresa importa y vende en Ecuador.' },
  { path: '/logistics/quality', name: 'Control de calidad', reason: 'La inspección se registra en Bodega → Recepción.' },
  { path: '/logistics/costs', name: 'Costos y liquidaciones logísticas', reason: 'El costeo de la importación está en Importaciones → Pedidos y costeo.' },
  { path: '/logistics/returns', name: 'Devoluciones logísticas', reason: 'Las devoluciones de clientes se registran en Ventas.' },
  { path: '/logistics/inventory-traceability', name: 'Inventarios y trazabilidad', reason: 'Duplicaba el módulo Inventario.' },
  { path: '/sales', name: 'Ventas (carrito del back-office)', reason: 'Las ventas se hacen en el punto de venta (/pos) y se controlan en Cajas y turnos.' },
  { path: '/products/advanced', name: 'Herramientas avanzadas de productos', reason: 'Kits, sustitutos, relacionados y etiquetas están ahora en la ficha del producto → Relacionados.' },
  { path: '/suppliers/evaluation', name: 'Evaluación y riesgos de proveedores', reason: 'Es de compras corporativas; se puede recuperar si hace falta.' },
  { path: '/suppliers/analysis', name: 'Análisis de proveedores', reason: 'Es de compras corporativas; se puede recuperar si hace falta.' },
];

/** Pantalla retirada a la que corresponde la URL (coincidencia exacta o subruta), o null. */
export function retiredRoute(pathname: string) {
  return RETIRED_ROUTES.find((route) => pathname === route.path || (route.path !== '/logistics' && pathname.startsWith(`${route.path}/`))) ?? null;
}

/** ¿La URL actual pertenece a este módulo? (para marcarlo activo en el menú) */
export function isModuleActive(module: ErpModule, pathname: string) {
  const matches = (prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
  if (module.activePrefixes?.some(matches)) return true;
  return matches(module.path);
}
