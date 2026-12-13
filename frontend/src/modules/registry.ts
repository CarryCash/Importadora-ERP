import {
  BarChart3,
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
  Wrench,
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

/** Bodega (D32, D42): cualquiera de sus pantallas da acceso al módulo. */
const LOGISTICS_PERMISSIONS = [
  'receiving.read',
  'dispatch.read',
  'dispatch.manage',
  'dispatch.pick',
  'dispatch.confirm',
  'transfers.read',
  'transfers.request',
  'transfers.ship',
  'transfers.receive',
  'storage.write',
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
    alwaysEnabled: true, // D82: fijo en todos los tipos de negocio (lo usa el POS)
  },
  {
    id: 'products',
    name: 'Productos',
    family: 'business',
    icon: Package,
    path: '/products',
    access: { anyPermission: ['products.read'] },
    status: 'available',
    alwaysEnabled: true, // D82: fijo en todos los tipos de negocio (lo usa el POS)
  },
  {
    id: 'repairs',
    name: 'Servicio técnico',
    family: 'business',
    icon: Wrench,
    path: '/repairs',
    access: { anyPermission: ['repairs.read', 'repairs.manage'] },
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
    alwaysEnabled: true, // D82: fijo en todos los tipos de negocio (lo usa el POS)
  },
  {
    id: 'suppliers',
    name: 'Proveedores',
    family: 'business',
    icon: Factory,
    path: '/suppliers',
    // Reducido a una sola pantalla (2026-12-01): lista, ficha y formulario corto enfocado en
    // Ecuador. Aprobaciones, documentos, categorías, configuración y la vista 360 se retiraron.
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
    id: 'reports',
    name: 'Reportes',
    family: 'business',
    icon: BarChart3,
    path: '/reports',
    // D46: ventas, inventario, compras y cuentas; cada sección según el permiso del área.
    access: { anyPermission: ['reports.read'] },
    status: 'available',
    alwaysEnabled: true,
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
    status: 'available',
    alwaysEnabled: true,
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
    path: '/bodega',
    children: [
      { label: 'Panel', path: '/bodega' },
      { label: 'Recepción', path: '/receiving' },
      { label: 'Despacho', path: '/dispatch' },
      { label: 'Transferencias', path: '/transfers' },
      { label: 'Cuarentena', path: '/quarantine' },
      { label: 'Bodegas y ubicaciones', path: '/warehouses' },
    ],
    activePrefixes: ['/bodega', '/receiving', '/storage', '/dispatch', '/transfers', '/quarantine', '/warehouses', '/logistics/configuration'],
    access: { anyPermission: LOGISTICS_PERMISSIONS },
    status: 'available',
  },
  {
    id: 'imports',
    name: 'Importaciones',
    family: 'operations',
    icon: Ship,
    path: '/imports',
    activePrefixes: ['/logistics/imports'],
    access: {
      anyPermission: ['imports.read', 'imports.write'],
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

  // ── Localización Ecuador (D14) ───────────────────────────────────────
  {
    id: 'sri',
    name: 'SRI y comprobantes electrónicos',
    family: 'ecuador',
    icon: FileText,
    path: '/sri',
    access: { anyPermission: ['sri.read'] },
    status: 'available',
    alwaysEnabled: true,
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
/**
 * Pantalla de un módulo apagado para la empresa (D82): se muestra un aviso en lugar de cargarla.
 * El API también la bloquea; apagar no borra datos.
 */
export function disabledModuleFor(pathname: string, enabledModules: string[]): ErpModule | null {
  const match = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
  const found = MODULES.find(
    (m) => !m.alwaysEnabled && m.status === 'available' && [m.path, ...(m.activePrefixes ?? []), ...(m.children?.map((c) => c.path) ?? [])].some(match),
  );
  return found && !isModuleEnabled(found, enabledModules) ? found : null;
}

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
  { path: '/products/advanced', name: 'Herramientas avanzadas de productos', reason: 'Todo lo de «Avanzado» está ahora en la ficha del producto y en Categorías y marcas.' },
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
