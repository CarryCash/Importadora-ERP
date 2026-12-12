import { isAdmin, navigationModules, retiredRoute, type ErpModule } from './registry';

/*
 * Pantallas y secciones que encuentra el buscador del ERP (D66).
 * Parte del registro de módulos (lo que el usuario ve en el menú) y le suma las pestañas y
 * subpantallas de cada módulo con palabras con las que la gente las busca. Una sección solo
 * aparece si su módulo está visible para el usuario y, si lo pide, con su permiso propio.
 */

export interface ScreenEntry {
  label: string;
  href: string;
  /** Módulo al que pertenece (para el texto «Clientes › …»). */
  module: string;
  words: string;
}

type Extra = { label: string; href: string; words: string; permission?: string; adminOnly?: boolean };

const EXTRAS: Record<string, Extra[]> = {
  dashboard: [],
  cash_registers: [
    { label: 'Turnos abiertos y cerrados', href: '/cash-registers?tab=shifts', words: 'turnos apertura cierre cajero arqueo z' },
    { label: 'Cajeros y cajas', href: '/cash-registers?tab=cashiers', words: 'cajas terminales asignar cajero fondo fijo apertura punto de emision' },
    { label: 'Ventas del POS', href: '/cash-registers?tab=sales', words: 'ventas facturas tickets punto de venta' },
    { label: 'Reportes de caja', href: '/cash-registers?tab=reports', words: 'reporte caja cuadre diferencias movimientos devoluciones descuentos anuladas cajero medio de pago' },
    { label: 'Esperas, devoluciones y anulaciones', href: '/cash-registers?tab=holds', words: 'espera anular anulacion devolucion solicitudes' },
    { label: 'Ventas sin conexión', href: '/cash-registers?tab=offline', words: 'offline sin internet sincronizar' },
    { label: 'Dispositivos de caja', href: '/cash-registers?tab=devices', words: 'impresora ticketera balanza gaveta lector agente datafono tarjeta datafast medianet pinpad voucher' },
    { label: 'Parámetros de caja', href: '/cash-registers?tab=settings', words: 'parametros motivos limites turno horas consumidor final', permission: 'pos.terminals' },
  ],
  customers: [],
  products: [
    { label: 'Nuevo producto', href: '/products/new', words: 'crear producto agregar alta', permission: 'products.write' },
    { label: 'Categorías y marcas', href: '/products/catalogs', words: 'categorias marcas familias modelos fabricantes catalogos' },
    { label: 'Listas de precios', href: '/products/pricing', words: 'precios listas mayorista distribuidor tarifas' },
    { label: 'Cupones y combos', href: '/products/promotions', words: 'cupones cupon combos promociones descuentos campañas' },
    { label: 'Etiquetas de productos', href: '/products/labels', words: 'etiquetas codigo de barras imprimir precios' },
    { label: 'Importar productos desde Excel', href: '/products/import', words: 'importar excel carga masiva csv', permission: 'products.write' },
  ],
  inventory: [
    { label: 'Existencias', href: '/inventory?tab=stock', words: 'stock existencias disponible lotes' },
    { label: 'Reposición', href: '/inventory?tab=reorder', words: 'reposicion minimo bajo stock pedir' },
    { label: 'Ajustes de inventario', href: '/inventory?tab=adjust', words: 'ajuste merma perdida sobrante' },
    { label: 'Conteo físico', href: '/inventory?tab=count', words: 'conteo fisico toma inventario' },
    { label: 'Kardex', href: '/inventory?tab=kardex', words: 'kardex movimientos entradas salidas historial' },
    { label: 'Valoración del inventario', href: '/inventory?tab=valuation', words: 'valoracion costo valorizado' },
    { label: 'Inventario inicial', href: '/inventory/opening', words: 'inventario inicial apertura carga saldo' },
  ],
  suppliers: [],
  finance: [
    { label: 'Resumen financiero', href: '/finance?tab=summary', words: 'resumen utilidad periodo balance' },
    { label: 'Cuentas por pagar', href: '/finance?tab=payables', words: 'por pagar deudas proveedores pagos' },
    { label: 'Cuentas por cobrar', href: '/finance?tab=receivables', words: 'por cobrar credito clientes cartera cobros' },
    { label: 'Gastos', href: '/finance?tab=expenses', words: 'gastos egresos servicios arriendo' },
  ],
  accounting: [
    { label: 'Libro diario', href: '/accounting?tab=journal', words: 'libro diario asientos partida doble contabilidad' },
    { label: 'Libro mayor', href: '/accounting?tab=ledger', words: 'libro mayor movimientos cuenta saldo' },
    { label: 'Balance y resultados', href: '/accounting?tab=balance', words: 'balance comprobacion resultados situacion' },
    { label: 'Plan de cuentas', href: '/accounting?tab=accounts', words: 'plan cuentas contables catalogo niif' },
  ],
  sri: [
    { label: 'Comprobantes electrónicos SRI', href: '/sri?tab=documents', words: 'sri facturas electronicas xml ride clave acceso nota credito' },
    { label: 'Secuenciales SRI', href: '/sri?tab=sequences', words: 'secuenciales establecimiento punto emision digitos factura' },
    { label: 'Firma electrónica (.p12)', href: '/sri?tab=config', words: 'firma electronica p12 pfx certificado pruebas produccion rimpe' },
  ],
  reports: [
    { label: 'Reporte de ventas', href: '/reports?tab=sales', words: 'reporte ventas margen excel' },
    { label: 'Tablero POS', href: '/reports?tab=pos', words: 'tablero pos analitica horas pico cajeros tickets caja rentabilidad', permission: 'pos.reports' },
    { label: 'Reporte de inventario', href: '/reports?tab=inventory', words: 'reporte inventario valorizado sin movimiento por vencer bajo minimo' },
    { label: 'Reporte de compras', href: '/reports?tab=purchases', words: 'reporte compras proveedor mes' },
    { label: 'Reporte por cobrar y por pagar', href: '/reports?tab=accounts', words: 'reporte cartera cuentas cobrar pagar' },
  ],
  logistics: [
    { label: 'Compra nacional (recepción)', href: '/receiving?tab=national', words: 'compra nacional ingreso factura proveedor recibir' },
    { label: 'Historial de recepciones', href: '/receiving?tab=history', words: 'historial recepciones notas de ingreso' },
    { label: 'Ventas por despachar', href: '/dispatch?tab=sales', words: 'despachar entregas domicilio' },
    { label: 'Despachos realizados', href: '/dispatch?tab=done', words: 'despachados guias entregados' },
    { label: 'Almacenamiento', href: '/storage', words: 'ubicar ubicaciones perchas almacenamiento' },
  ],
  imports: [
    { label: 'Nueva importación', href: '/imports/new', words: 'crear importacion pedido embarque', permission: 'imports.write' },
  ],
  tax: [],
  users: [
    { label: 'Roles y permisos', href: '/users?tab=roles', words: 'roles permisos puestos accesos', adminOnly: true },
  ],
  company: [
    { label: 'Datos tributarios de la empresa', href: '/company?tab=profile', words: 'ruc razon social regimen contribuyente especial matriz' },
    { label: 'Sucursales', href: '/company?tab=branches', words: 'sucursales locales establecimiento' },
    { label: 'Formas de pago', href: '/company?tab=payments', words: 'formas de pago efectivo tarjeta transferencia codigo sri' },
    { label: 'Cuentas de dinero', href: '/company?tab=accounts', words: 'cuentas bancos caja fuerte datafast' },
  ],
  settings: [
    { label: 'Plugins', href: '/settings?tab=plugins', words: 'plugins extensiones complementos instalar activar desinstalar', adminOnly: true },
  ],
};

/** Palabras del módulo completo (además de su nombre). */
const MODULE_WORDS: Record<string, string> = {
  dashboard: 'inicio panel resumen indicadores',
  cash_registers: 'pos punto de venta cajas turnos',
  customers: 'clientes cartera compradores',
  products: 'productos catalogo sku articulos',
  inventory: 'inventario stock existencias',
  suppliers: 'proveedores fabricas compras',
  finance: 'finanzas dinero',
  reports: 'reportes informes excel',
  logistics: 'bodega almacen logistica',
  imports: 'importaciones embarques contenedores aduana',
  tax: 'impuestos iva fodinfa isd tributario',
  users: 'usuarios equipo personal',
  company: 'empresa compañia negocio',
  settings: 'configuracion modulos preferencias',
};

type User = { role?: string; roles?: string[]; permissions?: string[] } | null;

export function screensFor(user: User, enabledModules: string[]): ScreenEntry[] {
  const modules: ErpModule[] = navigationModules(user, enabledModules);
  const admin = Boolean(user && isAdmin(user));
  const has = (permission?: string) => !permission || admin || Boolean(user?.permissions?.includes(permission));
  const out: ScreenEntry[] = [];
  for (const m of modules) {
    out.push({ label: m.name, href: m.path, module: m.name, words: MODULE_WORDS[m.id] ?? '' });
    for (const child of m.children ?? []) {
      if (child.path !== m.path) out.push({ label: child.label, href: child.path, module: m.name, words: '' });
    }
    for (const extra of EXTRAS[m.id] ?? []) {
      if (extra.adminOnly && !admin) continue;
      if (!has(extra.permission)) continue;
      out.push({ label: extra.label, href: extra.href, module: m.name, words: extra.words });
    }
  }
  out.push({ label: 'Mi perfil', href: '/profile', module: 'Cuenta', words: 'perfil contraseña clave cuenta foto' });
  return out.filter((s) => !retiredRoute(s.href.split('?')[0]));
}

export const plainText = (value: string) =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('es').trim();

/** Coincide si todas las palabras buscadas aparecen en el nombre, el módulo o sus palabras clave. */
export function matchScreens(screens: ScreenEntry[], query: string, limit = 8) {
  const terms = plainText(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return screens
    .map((s) => {
      const label = plainText(s.label);
      const haystack = `${label} ${plainText(s.module)} ${plainText(s.words)}`;
      if (!terms.every((t) => haystack.includes(t))) return null;
      const score = (label.startsWith(terms[0]) ? 3 : 0) + (terms.every((t) => label.includes(t)) ? 2 : 0) + (s.href.includes('?') ? 0 : 1);
      return { s, score };
    })
    .filter((x): x is { s: ScreenEntry; score: number } => x !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}
