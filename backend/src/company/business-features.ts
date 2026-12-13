/**
 * Funciones opcionales por empresa y tipos de negocio (D82).
 * Lo fijo en todos los tipos (POS y caja, productos, inventario, clientes, SRI, contabilidad, reportes,
 * equipo y configuración) no está aquí: no se puede apagar. Apagar una función nunca borra datos.
 */

export type FeatureKey = 'suppliers' | 'finance' | 'logistics' | 'imports' | 'creditSales' | 'integrations' | 'repairs';
export type FeatureMap = Record<FeatureKey, boolean>;

export interface FeatureDef {
  key: FeatureKey;
  label: string;
  description: string;
  /** Funciones que deben estar encendidas para encender esta. */
  requires: FeatureKey[];
  /** Se guarda en la lista de módulos del menú (`enabledModules`) o como una opción suelta. */
  storage: 'module' | 'flag';
}

export const FEATURES: FeatureDef[] = [
  {
    key: 'suppliers',
    label: 'Proveedores',
    description: 'Ficha de proveedores nacionales y del exterior, para compras, gastos y cuentas por pagar.',
    requires: [],
    storage: 'module',
  },
  {
    key: 'finance',
    label: 'Finanzas',
    description: 'Cuentas por cobrar y por pagar, gastos, centros de costo y resumen por período.',
    requires: ['suppliers'],
    storage: 'module',
  },
  {
    key: 'logistics',
    label: 'Bodega',
    description: 'Varias bodegas y ubicaciones, recepción de compras, despachos, transferencias y cuarentena. Sin esto, la mercadería entra por Inventario → Entradas.',
    requires: [],
    storage: 'module',
  },
  {
    key: 'imports',
    label: 'Importaciones',
    description: 'Embarques desde el exterior con costeo ecuatoriano completo (aranceles, FODINFA, gastos, reparto) y recepción en bodega.',
    requires: ['suppliers', 'logistics'],
    storage: 'module',
  },
  {
    key: 'creditSales',
    label: 'Venta a crédito',
    description: 'Vender a plazo con límite de crédito por cliente y cobrar después en la caja o la oficina.',
    requires: ['finance'],
    storage: 'flag',
  },
  {
    key: 'integrations',
    label: 'Integraciones (webhooks)',
    description: 'Avisar a otros sistemas (tienda en línea, CRM, contador) cuando hay ventas, facturas o clientes nuevos.',
    requires: [],
    storage: 'flag',
  },
  {
    key: 'repairs',
    label: 'Servicio técnico',
    description: 'Órdenes de reparación: lo que se recibe con fotos y firma, hallazgos al abrir el equipo, aviso por WhatsApp, entrega con garantía y documentos en PDF con QR.',
    requires: [],
    storage: 'module',
  },
];

export const FEATURE_KEYS = FEATURES.map((f) => f.key);

export type BusinessType = 'importadora' | 'distribuidora' | 'pequeno' | 'tecnico' | 'personalizado';

export const BUSINESS_TYPES: Array<{ key: BusinessType; label: string; description: string; features: FeatureMap | null }> = [
  {
    key: 'importadora',
    label: 'Importadora',
    description: 'Compra en el exterior, nacionaliza, guarda en bodegas y vende al por mayor y menor.',
    features: { suppliers: true, finance: true, logistics: true, imports: true, creditSales: true, integrations: true, repairs: false },
  },
  {
    key: 'distribuidora',
    label: 'Distribuidora',
    description: 'Compra a proveedores nacionales, maneja bodegas y despachos, vende a crédito a negocios.',
    features: { suppliers: true, finance: true, logistics: true, imports: false, creditSales: true, integrations: true, repairs: false },
  },
  {
    key: 'pequeno',
    label: 'Negocio pequeño',
    description: 'Tienda, minimarket, ferretería o local con una bodega: vende en caja y lleva sus gastos.',
    features: { suppliers: true, finance: true, logistics: false, imports: false, creditSales: false, integrations: false, repairs: false },
  },
  {
    key: 'tecnico',
    label: 'Celulares y servicio técnico',
    description: 'Vende equipos y accesorios en caja y repara celulares: órdenes de servicio con fotos, firma y garantía.',
    features: { suppliers: true, finance: true, logistics: false, imports: false, creditSales: false, integrations: false, repairs: true },
  },
  {
    key: 'personalizado',
    label: 'Personalizado',
    description: 'Elige tú qué funciones usar.',
    features: null,
  },
];

const MODULE_FEATURES = FEATURES.filter((f) => f.storage === 'module').map((f) => f.key);

/**
 * Lee las funciones de la configuración guardada. Empresas anteriores a D82 sin lista de módulos:
 * todo encendido (como funcionaban). Venta a crédito sigue apagada si nunca se encendió;
 * Integraciones sigue encendida si nunca se apagó.
 */
export function readFeatures(settings: Record<string, any> | null | undefined): FeatureMap {
  const s = settings ?? {};
  const modules: unknown = s.enabledModules;
  const hasList = Array.isArray(modules);
  const map = {} as FeatureMap;
  for (const key of MODULE_FEATURES) map[key] = hasList ? (modules as unknown[]).includes(key) : true;
  // D87: Servicio técnico es nuevo; sin lista (empresas anteriores a D82) queda apagado.
  if (!hasList) map.repairs = false;
  map.creditSales = s.creditSales === true || s.creditSales === 'true';
  map.integrations = !(s.integrations === false || s.integrations === 'false');
  return map;
}

/** Devuelve el primer problema de dependencias, o null si todo cuadra. */
export function dependencyProblem(map: FeatureMap): string | null {
  for (const f of FEATURES) {
    if (!map[f.key]) continue;
    const missing = f.requires.filter((r) => !map[r]);
    if (missing.length) {
      const names = missing.map((m) => FEATURES.find((x) => x.key === m)!.label).join(' y ');
      return `«${f.label}» necesita ${names}. Enciéndelo también o apaga «${f.label}».`;
    }
  }
  return null;
}

/** Qué se guarda en company_settings a partir del mapa de funciones. */
export function featuresToSettings(map: FeatureMap, previousModules: unknown) {
  const kept = Array.isArray(previousModules) ? (previousModules as unknown[]).filter((m) => typeof m === 'string' && !MODULE_FEATURES.includes(m as FeatureKey)) : [];
  const enabledModules = [...new Set(['dashboard', 'customers', 'products', 'inventory', ...(kept as string[]), ...MODULE_FEATURES.filter((k) => map[k])])];
  return { enabledModules, creditSales: map.creditSales, integrations: map.integrations };
}

/**
 * Rutas del API de cada función. Una ruta de una función apagada responde 403.
 * `except`: lecturas que otras pantallas siguen usando (p. ej. la lista de bodegas al asignar usuarios).
 */
const ROUTES: Array<{ feature: FeatureKey; prefix: string; except?: (method: string, path: string) => boolean }> = [
  { feature: 'suppliers', prefix: '/api/supplier-admin' },
  { feature: 'finance', prefix: '/api/finance' },
  { feature: 'logistics', prefix: '/api/bodega', except: (m, p) => m === 'GET' && p === '/api/bodega/warehouses' },
  { feature: 'imports', prefix: '/api/imports' },
  { feature: 'imports', prefix: '/api/import-admin' },
  { feature: 'imports', prefix: '/api/bodega/receiving/imports' },
  { feature: 'imports', prefix: '/api/bodega/receiving/import' },
  { feature: 'integrations', prefix: '/api/webhooks' },
  { feature: 'repairs', prefix: '/api/repairs' },
  { feature: 'repairs', prefix: '/api/pos/repairs' },
];

export function featuresForPath(method: string, rawPath: string): FeatureKey[] {
  const path = rawPath.split('?')[0].replace(/\/+$/, '');
  const m = method.toUpperCase();
  return [
    ...new Set(
      ROUTES.filter((r) => (path === r.prefix || path.startsWith(`${r.prefix}/`)) && !r.except?.(m, path)).map((r) => r.feature),
    ),
  ];
}

export function featureLabel(key: FeatureKey) {
  return FEATURES.find((f) => f.key === key)?.label ?? key;
}
