# Registro de decisiones técnicas

Cada decisión indica estado: **propuesta** (pendiente de aprobación), **aprobada**, **implementada** o **descartada**. El razonamiento completo de D1–D8 está en `docs/frontend/FRONTEND_AUDIT.md` §8.

| ID | Decisión | Estado |
|---|---|---|
| D1 | Shell persistente en `app/(erp)/layout.tsx` en lugar de `<Navbar/>` en cada página | **implementada** (Etapa 1): 38 páginas sin `<Navbar/>`; el menú es el mismo nodo al navegar (verificado en navegador) |
| D2 | Cliente HTTP único `lib/api/client.ts` sobre `fetch` (sin axios) | **implementada** (Etapa 1): token desde `lib/api/session.ts`, 401, errores, idempotencia. Las páginas se migran en la Etapa 3 |
| D3 | Protección de rutas en el cliente (el token vive en `localStorage`; un `proxy` de Next no puede leerlo) | **implementada** parcialmente: `SessionGuard` + interceptor 401 temporal (`67eb699`) |
| D4 | Sistema de diseño propio: tokens CSS + CSS Modules, sin Tailwind ni librería de componentes | **implementada** (Etapa 1): `styles/tokens.css`, `components/ui/*`, catálogo en `/design-system` (solo desarrollo) |
| D5 | Carga diferida de librerías y componentes pesados | **implementada**: xlsx (`67eb699`), recharts (`8b5acdb`); framer-motion fuera del menú |
| D6 | Estado del servidor con un hook propio `useApiQuery`; TanStack Query solo si hace falta y con aprobación | **implementada** (Etapa 1): `lib/api/query.ts` sobre `useSyncExternalStore` |
| D7 | Tema antes del primer pintado y fuentes con `next/font` | **implementada** (`67eb699`) |
| D8 | Formatear el código comprimido en commits solo de formato | **implementada** (`c64fbf4`) |
| D9 | Dos aplicaciones en el mismo sistema: grupos de rutas `(erp)` y `(pos)` con layouts propios y núcleo compartido | **implementada** (Etapa 1): `/pos` es un marcador hasta la Etapa 2 |
| D10 | Registro de módulos único (familia, rutas, permiso, icono, estado) que genera menú, Setup y activación por empresa | **implementada** para el menú (Etapa 1): `modules/registry.ts`; Setup y activación en la Etapa 3 |
| D11 | Alcance ampliado a backend y base de datos | **aprobada** por el propietario (2026-11-22) |
| D12 | El POS se apoya en **sesiones de caja** (apertura, movimientos, cierre, arqueo) en backend; cada venta del POS queda ligada a sesión, punto de venta y sucursal | **aprobada** (2026-11-22): cajas, sesiones, movimientos, rol `cajero`, sin anulación tras el cierre, sin crédito en el POS — `docs/pos/DISENO_POS.md` §3–4 |
| D13 | Aislamiento multiempresa (P0) antes de construir módulos nuevos sobre el backend | **completada** (2026-11-22): las 82 consultas del escaneo revisadas en la Etapa 1, en 4 lotes con pruebas; 9 fugas corregidas, 36 pruebas de integración en `importadora_test` (`docs/backend/ISOLATION_AUDIT.md` §5) |
| D14 | SRI y motor tributario al final; mientras tanto, el modelo de datos reserva sus campos y el registro de módulos lo muestra como planificado | **aprobada** (especificación maestra y pedido del propietario) |
| D15 | Reglas legales como parámetros versionados (fuente, vigencia, revisión), nunca constantes en código; el IVA fijo actual se migra cuando exista el registro de parámetros | propuesta |
| D16 | Numeración de ventas con contador transaccional por empresa, sucursal y año (como `invoice_internal_sequences`) y `UNIQUE (company_id, sale_number)` | **aprobada** (2026-11-22): serie por empresa, sucursal y año — `docs/pos/DISENO_POS.md` §2 |
| D17 | Cierre de recepción → FIFO: capas y saldos en la bodega, ubicación y lote reales del inventario recibido; las recepciones de transferencias no crean capas ni saldos | **aprobada** (propietario, 2026-11-22); validar con contador en la Etapa 5 |
| D18 | Menú de una importadora/distribuidora ecuatoriana: Logística (14 secciones) pasa a **Bodega** (5); Usuarios y Seguridad se unen; Proveedores pierde Evaluación y Análisis; Punto de venta siempre activo. Las pantallas retiradas se listan en `RETIRED_ROUTES` (`modules/registry.ts`), muestran un aviso y conservan su código y datos | **implementada** (2026-11-29, aprobada por el propietario) |
| D19 | Liquidación de importación ecuatoriana: FOB por línea, flete/seguro/gastos prorrateados por valor FOB, CIF, ad valorem por línea, FODINFA, ISD; el IVA de importación es crédito tributario y no entra al costo. Tasas en `tax_parameters` con fuente y vigencia (avance de D15). Reliquidación permitida solo antes de recibir. Importaciones anteriores quedan como `legacy_even` | **implementada** (2026-11-29, aprobada por el propietario) |
| D20 | POS aparte del ERP: misma app y API, pero entrada (/pos) y sesión propias (claves `pos_token`/`pos_user`); el cajero no entra al ERP. Cada cajero tiene una caja asignada (`pos_cashier_assignments`) y su turno dura 8 h desde la apertura (`pos_settings.shift_hours`, `cash_sessions.shift_ends_at`): al vencer no vende y debe cerrar. Ventas del back-office retirada; el admin controla todo en Cajas y turnos (/cash-registers) | **implementada** (2026-11-29, aprobada por el propietario) |
| D21 | Cartera de clientes enfocada en Ecuador: identificación SRI validada, régimen (General/RIMPE), contribuyente especial, agente de retención, obligado a llevar contabilidad, correo para factura electrónica, provincia/cantón en listas y lista de precios del cliente. Salen de la pantalla insights, GPS, días de visita y descuento fijo (los datos se conservan) | **implementada** (2026-11-29, aprobada por el propietario) |
| D22 | El administrador configura desde la UI (crear, editar, desactivar/eliminar), nunca solo por código o SQL. Primera entrega: horas de turno por cajero (`pos_cashier_settings`, vacío = horas de la empresa), CRUD de cajas (eliminar solo si nunca tuvo turnos; si no, desactivar) y parámetros tributarios por empresa (`tax_parameters.company_id`, la base del sistema no se borra; permiso `tax.parameters`) | **implementada** (2026-11-29, pedido del propietario) |
| D23 | Pantalla Empresa (/company): datos tributarios (RUC validado, régimen, contribuyente especial, agente de retención, matriz), sucursales con establecimiento SRI de 3 dígitos (no se eliminan: se desactivan) y formas de pago configurables (`payment_methods`: nombre, tipo, código SRI, referencia obligatoria). El tipo de cada pago lo toma el backend de la configuración; un solo efectivo por empresa, que no se desactiva (lo usa el arqueo) | **implementada** (2026-11-29, aprobada por el propietario) |
| D24 | Inicio enfocado (GET /api/dashboard/overview, fechas en la zona de la empresa): ventas de hoy y del mes con IVA y margen, cajas y turnos vencidos, cartera, inventario a costo, sin stock/bajo mínimo, lotes por vencer, importaciones en camino, crédito de IVA en importaciones y alertas para corregir. Productos: lista con costo real de importación, precio sin IVA, PVP y margen; ficha rápida (tarifa IVA por código SRI, subpartida, ad valorem); cambios masivos de precio (% o margen sobre costo) y de IVA; catálogo `iva_tariffs` editable por el admin. La ficha completa se mantiene | **implementada** (2026-11-30, aprobada por el propietario) |
| D25 | Notificaciones en la barra superior (campana junto al tema): **Pendientes** calculados en vivo (turnos vencidos, importaciones que llegan o atrasadas, lotes por vencer, cobros vencidos, créditos por aprobar, bajo stock, IVA no vigente, sin precio, cajeros sin caja, clientes con RUC sin correo, empresa incompleta) y **Actividad** de 7 días (anulaciones, cierres de caja con diferencia o forzados, créditos, clientes e importaciones nuevas y cambios auditados de precios, IVA, tasas, empresa, sucursales y formas de pago). Se calculan desde los datos (sin depender de que cada módulo "emita"); `user_notification_state` guarda lo visto por usuario. Se actualiza cada minuto | **implementada** (2026-11-30, pedido del propietario) |
| D26 | Ficha del producto conectada al ERP (/products/[id], GET /api/product-hub/products/:id): Resumen, Fotos, Precios (listas e historial), Inventario (stock por bodega, lotes, kardex), Importación (costos reales por importación), Proveedores, Ventas (12 meses, mejores clientes) y Relacionados (kits, sustitutos, etiquetas). Fotos guardadas en la base de datos (`product_media_versions.content`, máx. 5 MB y 12 por producto), visibles en la lista y el POS. Categorías/marcas/fabricantes con conteo, eliminación solo sin productos, mover productos y valores por defecto de la categoría (IVA, ad valorem, margen objetivo). Listas de precios: generar en lote y eliminar si nunca se usaron. El editor anterior queda en /products/[id]/avanzado y /products/catalogs/avanzado; Herramientas avanzadas retirada | **implementada** (2026-11-30, aprobada por el propietario) |

## D9 — Back-office y POS en el mismo sistema

1. **Problema**: el POS necesita una experiencia distinta (pantalla completa, táctil, rápida) pero los mismos datos, permisos y sesión que el back-office.
2. **Hoy**: el POS es un carrito dentro de `/sales`, con el menú lateral y la estructura del back-office.
3. **Alternativas**: (a) seguir dentro de `/sales`; (b) aplicación separada (otro proyecto Next o app de escritorio); (c) grupo de rutas `(pos)` en la misma app con su propio layout.
4. **Recomendación**: (c). Una sola instalación, un solo login y un solo despliegue; el POS no carga el código del back-office porque Next divide el JS por ruta.
5. **Desventaja**: el POS no funciona sin conexión. Si en el futuro se necesita venta offline, se evaluaría una PWA con cola local; no se diseña ahora.
6. **Verificación**: `/pos` sin menú lateral; un cajero con solo permisos `pos.*` no ve el back-office; tamaño de JS de `/pos` medido con el método de `PERFORMANCE_BASELINE.md`.

## D10 — Registro de módulos

1. **Problema**: la visión tiene decenas de módulos en 5 familias; hoy el menú son ~37 entradas escritas a mano en `SidebarNav.tsx` y el filtro por empresa usa una lista suelta (`defaultSidebarModules`).
2. **Recomendación**: un archivo `modules/registry.ts` con, por módulo: `id`, `familia`, `rutas`, `permiso`, `icono`, `estado` (disponible / en desarrollo / planificado). El menú, el Setup y la configuración de módulos por empresa leen de ahí.
3. **Ventaja**: agregar un módulo es agregar una entrada; los módulos planificados (Contabilidad, Nómina, SRI) aparecen en el mapa sin prometer funciones que no existen.
4. **Verificación**: el menú generado coincide con el actual para los módulos existentes; activar/desactivar un módulo en Configuración lo oculta del menú y bloquea su ruta.

## D12 — Sesiones de caja

1. **Problema**: un POS profesional necesita saber qué cajero cobró cuánto, en qué turno y con qué diferencia al cerrar; hoy no existe ese concepto.
2. **Modelo propuesto** (a detallar antes de la Etapa 2): `pos_terminals` (punto de venta por sucursal), `cash_sessions` (apertura, fondo inicial, cajero, estado, cierre, efectivo contado, diferencia), `cash_movements` (ingresos/egresos manuales con motivo), y `sales.cash_session_id`.
3. **Regla**: no se puede vender en el POS sin sesión abierta; una sesión cerrada es inmutable (correcciones por movimientos de ajuste auditados).
4. **Verificación**: pruebas de integración de apertura → ventas → cierre con diferencia; reporte Z coincide con la suma de ventas por forma de pago.

## D16 — Numeración de ventas

1. **Problema**: `sale_number` (`VTA-AAAA-NNNN`) se calcula con `COUNT(*)` de las ventas de **todas** las empresas del año, y tiene `UNIQUE` global.
2. **Consecuencias**: (a) dos ventas simultáneas —habitual con varias cajas en el POS— calculan el mismo número y una falla por la restricción única; (b) la numeración es compartida entre empresas y deja ver su volumen; (c) filtrar el conteo por empresa sin cambiar la restricción produciría duplicados entre empresas.
3. **Alternativas**: secuencia de PostgreSQL global (resuelve la carrera, no la numeración por empresa); `pg_advisory_xact_lock` + `COUNT` por empresa (como cotizaciones: correcto pero recuenta toda la tabla en cada venta); **tabla de contadores** por empresa/sucursal/año actualizada con `INSERT … ON CONFLICT DO UPDATE … RETURNING` dentro de la transacción.
4. **Recomendación**: tabla de contadores (patrón ya usado en `invoice_internal_sequences`), formato con código de sucursal (`VTA-MATRIZ-2026-000001`) y `UNIQUE (company_id, sale_number)`.
5. **Riesgo de migración**: bajo; la base real no tiene ventas a 2026-11-22. Los números existentes se conservarían.
6. **Verificación**: prueba de integración con ventas concurrentes (sin números repetidos ni fallos) y dos empresas con la misma secuencia.
