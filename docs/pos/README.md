# POS ERP Universal — README

> Documento de referencia **exclusivo del POS** (punto de venta). Versión 1.1 · 2026-12-08.
> Base: la *Especificación maestra del POS empresarial* (dic. 2026) entregada por el propietario,
> comparada contra el código real del repositorio (decisiones D12–D71 en `docs/DECISIONS.md`).
> Estado: aprobado. **Fase A (rediseño de la pantalla) implementada** (D57); estilo de escritorio empresarial optimizado para teclado y ratón **sin modo táctil** (D63, D71); fondo fijo con conteo a ciegas (D64); descuentos con supervisor y asignación de vendedor restaurados con precios unitarios de catálogo bloqueados (D71). **Fase B (pantalla del cliente)** rediseñada en modo 100 % pasivo de solo lectura (D58, D71). **Fase D (SRI)** base implementada en `/sri` lista para `.p12` (D65, D70), más ticket POS con autorización real del SRI solo cuando `status = 'authorized'`. **Contabilidad automática** en `/accounting` (D69), **tablero del POS** en `/reports?tab=pos` e **instalador Windows 1-clic** del agente (D68). Datáfono integrado con Datafast y Medianet: base con simulador (D67).

**Regla de calidad del proyecto:** no reconstruir lo que ya funciona · no agregar lo que no tiene una
justificación empresarial · no declarar terminado lo que no ha superado pruebas.

---

## 1. Qué es

Un punto de venta para Ecuador **dentro del ERP** (no una aplicación aparte): usa el mismo catálogo,
clientes, inventario, finanzas y, al final, la facturación electrónica del SRI.

| Decisión | Valor |
|---|---|
| Mercado | Universal (minimarket, ferretería, farmacia, tecnología, distribuidora, ropa…), inicia en Ecuador |
| Interfaz | Escritorio (teclado + ratón) + lector de códigos (sin modo táctil, D71) |
| Arquitectura | Monolito modular: NestJS + PostgreSQL + Next.js (frontend propio) |
| Conectividad | En línea; operación local temporal **solo** con política de contingencia explícita (fase posterior) |
| Facturación | Integración directa con el SRI (fase posterior; hoy se emite factura interna `not_issued`) |
| Hardware | Agente local por caja (ESC/POS, cajón, balanza) con respaldo en la impresión del navegador; lector como teclado |
| Fuente de verdad | El backend calcula y valida precio, descuento, IVA, total, stock, permisos y pagos. La pantalla solo estima |

**Principio rector:** una sola operación comercial, una sola fuente de verdad, trazabilidad completa.

---

## 2. Diseño de la pantalla de venta (prioridad 1)

Un buen POS no es el que muestra 30 botones: es el que permite **vender rápido, equivocarse poco y
encontrar lo avanzado cuando hace falta**. La pantalla se organiza en **tres niveles**.

### 2.1 Los tres niveles

| Nivel | Qué contiene | Cómo se ve |
|---|---|---|
| **1 · Siempre visible** | Buscador, carrito, cliente, total y **Cobrar (F9)** | Ocupa casi toda la pantalla |
| **2 · Acceso rápido** | En espera (F4), Retomar (solo si hay ventas en espera), Cotización, **Más** | Tres botones secundarios bajo «Cobrar» |
| **3 · Menú «Más»** | Todo lo demás, agrupado por tema | Panel que se abre con «Más» o `F12` |

Las **acciones de una línea** (cantidad, precio, descuento, nota, bodega, presentación, series, ficha,
duplicar, quitar) no son un nivel fijo: aparecen **solo al seleccionar un producto** del carrito.

### 2.2 Distribución

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Importadora · Matriz   Caja 1 · Ana   ⏱ Turno 5 h 12 min   ● En línea   ● SRI   [⌨/👆] [Salir] │  Encabezado
├───────────────────────────────────────────────────────┬──────────────────────────────┤
│ 🔍 Escanear o buscar producto (F2)                     │ Cliente (F7)                 │
├───────────────────────────────────────────────────────┤ Consumidor final   [Elegir]  │
│ Producto                     Cant.   P. unit.  Total  │ Vendedor: Ana (quien cobra)  │
│ Display Samsung A21          1 u     $17,00   $17,00  │──────────────────────────────│
│ Cable #12                    2,5 m   $2,00    $5,00   │ Subtotal            $22,00   │
│                                                       │ IVA 15 %             $3,30   │
│                                                       │ TOTAL A PAGAR       $25,30   │
├───────────────────────────────────────────────────────┤                              │
│ (solo con una línea elegida)                          │ [   Cobrar · F9           ]  │
│ Cantidad · Precio F6 · Desc. F8 · Nota · Sale de …     │ [En espera F4] [Cotización]  │
│ [Ficha F3] [Duplicar] [Quitar Supr]                    │ [Retomar (2)]  [Más ▾]       │
└───────────────────────────────────────────────────────┴──────────────────────────────┘
```

- **Encabezado:** empresa, sucursal, caja, cajero, tiempo de turno, **conexión con el servidor** y, cuando
  exista, **estado del servicio de facturación (SRI)** como indicador aparte (no son lo mismo). Selector
  **Salir**. Nada más.
- **Carrito:** producto, cantidad con su unidad (u, m, kg o la presentación), precio, total. Descuento,
  IVA, promoción, bodega de origen y garantía se muestran como **etiquetas pequeñas** en la línea, no
  como columnas, para no repetir lo que ya está en el panel de la línea.
- **Panel derecho:** cliente, vendedor, totales y los botones de nivel 1 y 2. La **lista de precios** y el
  **descuento general** pasan a un enlace discreto «Precio y descuento» bajo el total.
- **Avisos** (sin conexión, turno vencido, venta sin stock) en una franja bajo el encabezado.

### 2.3 Menú «Más»

| Grupo | Opciones | Notas |
|---|---|---|
| **Ventas** | Cotizaciones · Anticipos · Garantías · Cobrar deuda | «Cobrar deuda» solo si la empresa vende a crédito |
| **Posventa** | Devoluciones (F10) | |
| **Control de caja** | Movimientos · Arqueo · Ventas del turno · Reporte X · Incidencias · **Cerrar caja** | Cerrar caja va separado al final, con confirmación y arqueo obligatorio |
| **Equipo** | Ayuda y atajos (F1) | |

**Cerrar caja** y **Salir** nunca están juntos: Salir solo cierra la sesión del usuario (la caja sigue
abierta); Cerrar caja exige contar el efectivo.

### 2.4 Reglas de diseño

1. **Acciones contextuales:** sin productos no se muestran quitar, duplicar, precio, descuento ni
   «Cancelar venta»; sin ventas en espera no aparece «Retomar».
2. **Sin información repetida:** lo que está en la línea no se repite en el panel inferior, salvo costo y
   margen (solo con permiso `pos.margin`).
3. **Dos modos con jerarquía distinta:**
   - *Teclado:* buscador siempre enfocado, atajos, `5*código`, `2,5*código`.
   - *Nota (D64, D71):* el modo táctil y su grilla fueron retirados; la caja opera exclusivamente en escritorio teclado/ratón.
   El administrador elige el modo predeterminado **por caja**; el cajero puede cambiarlo.
4. **Cobrar siempre visible** y siempre el botón más grande.
5. **El estado manda el color:** verde en línea, ámbar turno por vencer o venta sin stock, rojo sin
   conexión o turno vencido.

### 2.5 Atajos

| Tecla | Hoy | Propuesta de la especificación | Recomendación |
|---|---|---|---|
| F1 | Ayuda (D57) | Ayuda | Hecho |
| F2 | Buscar | Buscar | Igual |
| F3 | Ficha del producto | Cambiar cantidad | Mantener ficha; la cantidad ya se cambia con `+ −` o escribiendo |
| F4 / ⇧F4 | En espera / Retomar | Suspender | Igual |
| F6 | Cambiar precio | Consultar precio | Mantener; «consultar precio» es la ficha (F3) |
| F7 | Cliente | Cliente | Igual |
| F8 / ⇧F8 | Descuento de línea / general | Descuento | Igual |
| F9 | Cobrar | Cobrar | Igual |
| F10 | Devolución | — | Igual |
| F12 | Más operaciones (D57) | — | Hecho |
| Supr | Quitar línea | Eliminar línea | Igual |
| Ctrl F / Ctrl D | Búsqueda avanzada / duplicar | — | Igual |

Los atajos serán configurables más adelante; ninguno debe chocar con el navegador (no se usan F5, F11,
Ctrl R, Ctrl W).

### 2.6 Pantalla de cobro

Total, cliente, documento (ticket interno / factura cuando exista SRI), formas de pago, recibido,
vuelto, pagos registrados y **saldo pendiente**. Pagos mixtos (efectivo + transferencia + tarjeta). Un
pago incompleto **nunca** se convierte en venta pagada (si la empresa vende a crédito, el saldo queda
como deuda explícita y autorizada). Ya existe (D47, D52); en el rediseño solo se ordena visualmente.

---

## 3. Qué ya está construido

| Área | Qué hay | Decisión |
|---|---|---|
| Cajas y turnos | Cajas por sucursal con punto de emisión, apertura con fondo por denominación, turno con vencimiento, relevo, cierre con arqueo, diferencia justificada/aprobada, reportes X y Z | D12, D52 |
| Venta | Buscador (código, SKU, nombre, marca, serie/IMEI, variantes, códigos adicionales), carrito con editor de línea, idempotencia (doble clic = una venta), numeración por sucursal | D16, D48, D49 |
| Precios | Motor único: lista del cliente → tipo de cliente → sucursal → público; reglas por producto/marca/categoría, escalas por cantidad, promociones con vigencia | D50 |
| Descuentos | Por línea (`F8` / doble clic en `% Des.`) y general (`Shift+F8`); límite por puesto; clave de supervisor (`pos.discount`, `pos.below_cost`); precios unitarios bloqueados (D64, D71) | D51, D71 |
| Cobros | Pagos mixtos, formas de pago configurables con código SRI, referencias de transferencia/tarjeta (sin datos completos de tarjeta), vuelto, crédito con cupo | D47, D52 |
| Caja | Movimientos (ingreso, egreso, retiro, gasto, pago autorizado), arqueos parciales, incidencias, anticipos | D52 |
| Esperas, devoluciones, anulaciones | Ventas en espera en el servidor (con vencimiento y mercadería apartada), devoluciones parciales con estado del producto y destino (venta o cuarentena), reembolso por el mismo medio, anulación con solicitud y aprobación | D38, D53 |
| Unidades | Presentaciones (caja/paquete con código y precio), fracciones (m, kg, l), etiquetas de balanza, venta sin stock con regularización | D54 |
| Documentos | Cotización → venta, vendedor distinto del cajero (`seller_id`), venta desde otra bodega o sucursal | D55, D71 |
| Productividad | Interfaz de escritorio teclado/ratón (sin modo táctil), descuentos por línea (`F8`) y general (`Shift+F8`) con autorización de supervisor, impresora por caja (58/80 mm, copias, impresión automática), garantía, etiquetas, plantillas por tipo de negocio | D56, D71 |
| Pantalla | Tres niveles, menú «Más», modo por caja, foco permanente en código/buscador | D57, D63, D71 |
| Pantalla del cliente | Segundo monitor **100 % pasivo (solo lectura)**: bienvenida con degradado de marca, logo, reloj y combos rotativos; carrito con miniaturas (`useDisplayPhotoCache`), último ítem, cupones/combos y ahorro; vista dividida de cobro en vivo y confirmación final | D58, D71 |
| Caja profesional | Cuentas de dinero, comisión y cuenta por forma de pago, cuadre de cada forma al cerrar, «Cuadre y cuentas» en el ERP, clave del supervisor por sucursal | D59 |
| Posventa y comercial | Cambio de producto con vale (del cliente o al portador, con vencimiento), defectuoso a la bodega de dañados, cupones, combos, historial del cliente en la caja | D60 |
| Sin conexión parcial | Catálogo guardado en la caja, venta de contado sin Internet con ticket provisional, cola con UUID sin duplicados, «Por revisar» / «No registrada» en el ERP | D61 |
| Hardware | Agente local vinculado con código de un solo uso: ticketera ESC/POS directa, cajón (al cobrar en efectivo o manual con motivo), balanza en vivo, aperturas registradas | D62 |
| Datáfono | Cobro con tarjeta en el datáfono integrado (Datafast, Medianet; simulador para pruebas), reverso, anulación desde la caja, registro manual solo con supervisor, voucher y reporte | D67 |
| Seguridad | Permisos `pos.*` por rol y empresa, rol `cajero`, autorizaciones de supervisor de un solo uso, auditoría en `audit_logs` | D12, D51 |
| Pruebas | 158 pruebas de integración (24 suites) y 6 del agente contra `importadora_test` | — |

---

## 4. Auditoría: especificación vs. código real

Leyenda: ✅ hecho · 🟡 parcial · ❌ falta · ⏸ pospuesto a propósito.

| # | Dominio | Estado | Qué falta o difiere |
|---|---|---|---|
| 01 | Terminal de ventas | ✅ | Tres niveles, menú «Más», cerrar caja protegido, F1/F12, escritorio teclado/ratón sin modo táctil, descuentos con supervisor y selector de vendedor (`seller_id`) manteniendo precios unitarios bloqueados (D57, D63, D64, D71). Pendiente: atajos configurables |
| 02 | Clientes | 🟡 | Búsqueda, alta rápida con consulta RUC SRI, crédito y saldo ✅ D65. Pantalla del cliente (segundo monitor 100 % pasivo rediseñado) ✅ D58, D71. Historial de compras ✅ D60. Falta elegir entre varias direcciones en la caja |
| 03 | Motor de precios | ✅ | Cupones y combos ✅ D60. Prioridad hoy fija en el código, no configurable por reglas; falta «margen mínimo» como regla de precio (existe bajo costo) |
| 04 | Cobros | ✅ | Mixtos ✅. Cuenta de destino, comisión y cuadre por forma de pago ✅ D59. Pendiente: varios adquirentes bancarios por tarjeta |
| 05 | Gestión de caja | ✅ | Arqueo de efectivo y cuadre de cada forma de pago al cerrar ✅ D59. Pendiente: conciliar contra el estado de cuenta importado |
| 06 | Ventas suspendidas | ✅ | — |
| 07 | Devoluciones y anulaciones | ✅ | Cambio de producto con vale y defectuoso a la bodega de dañados ✅ D60 (el cambio son dos documentos: devolución + venta, a propósito para el SRI) |
| 08 | Facturación electrónica | 🟡 | Módulo `/sri` implementado (`20270106_sri_electronic.sql`, XML, firma `.p12`, SOAP recepción/autorización, RIDE, emisión automática opcional desde POS) listo para operar al cargar certificado `.p12`; ticket POS imprime autorización y clave reales solo cuando `sri_documents.status = 'authorized'` ✅ D70. Pendiente: prueba en ambiente de producción/pruebas con `.p12` real, histórico de tarifas IVA/ICE y contingencia offline completa |
| 09 | Hardware | ✅ | Agente local autenticado, ESC/POS directo, cajón con registro, balanza en vivo ✅ D62; instalador gráfico de Windows en 1 clic (`Instalar-Agente-POS.bat` / `instalar-windows.ps1`) y asistente de vinculación mejorado ✅ D68. Pendiente: probar en equipos físicos (matriz en `agent/README.md`) |
| 10 | Conectividad | ✅ | Catálogo en caché, venta de contado sin conexión, cola con UUID e idempotencia, sincronización y revisión en el ERP ✅ D61. D79: crédito, vales y series sin conexión y apertura de la caja sin servidor (cada uno activable por la empresa) ✅ |
| 11 | Seguridad | ✅ | Permisos por rol y empresa ✅; cajero asignado a su caja ✅; clave del supervisor solo en sus sucursales ✅ D59; descuentos (`pos.discount`, `pos.below_cost`) sujetos a límite y supervisor manteniendo bloqueados precios unitarios manuales ✅ D71 |
| 12 | Reportes | ✅ | X/Z, ventas por vendedor, devoluciones ✅; tablero visual del POS en `/reports?tab=pos` (`PosDashboardReport.tsx` / `GET /api/pos/dashboard`) con gráficos, alertas en vivo, tablas por cajero/producto y exportación a Excel, sin tarjeta duplicada en Ventas ✅ D68 |
| 13 | Configuración | 🟡 | Cajas, parámetros, motivos, impresora, configuración SRI en `/sri` ✅. Pendiente: atajos configurables, historial de cambios visible |
| 14 | Integración ERP | ✅ | Inventario (FEFO, movimientos) ✅, clientes ✅, cobros y finanzas ✅; módulo `/accounting` y asientos contables automáticos de partida doble para ventas POS, anulaciones, devoluciones, cobros, gastos y cuentas por pagar ✅ D69 |

### 4.1 Diferencias de modelo de datos (no se renombran)

La especificación propone tablas `pos_*`. El ERP ya tiene equivalentes probados; **se conservan**:

| Especificación | Real | Nota |
|---|---|---|
| `pos_registers` | `pos_terminals` | + `emission_point`, impresora |
| `pos_sessions` / `pos_session_cash` | `cash_sessions` (+ `count_detail`, arqueos) | |
| `pos_sales` / `pos_sale_items` / `pos_sale_payments` | `sales` / `sales_items` / `sale_payments` | Compartidas con el módulo de ventas: una sola fuente de verdad |
| `pos_sale_taxes` | IVA por línea en `sales_items` | Falta tabla de impuestos por línea para ICE y varios impuestos |
| `pos_cash_movements` | `cash_movements` | |
| `pos_suspended_sales` | `pos_held_sales` | |
| `pos_refunds` / `pos_refund_items` | `returns` / `return_items` | |
| `pos_approvals` | `pos_authorizations` + `pos_void_requests` | |
| `pos_price_rules` / `pos_promotions` | `product_price_lists` / `product_price_rules`; `pos_coupons`, `pos_combos`, `pos_sale_promotions` | Cupones y combos desde D60 |
| `pos_devices` | `pos_devices` + `pos_drawer_events` | Agente de cada caja y aperturas del cajón (D62) |
| `pos_sync_operations` | `pos_offline_sales` | Ventas de la cola de la caja (D61) |
| `pos_audit_logs` | `audit_logs` | Compartida con todo el ERP |

### 4.2 Hallazgos que conviene corregir antes del SRI

1. **IVA sin vigencia:** `iva_tariffs` tiene código y tarifa pero no fecha de inicio/fin; la especificación
   pide tarifas versionadas con historial.
2. **Un solo impuesto por línea:** no hay ICE ni desglose por impuesto.
3. **Formas de pago ↔ XML ↔ finanzas:** existe `sri_code` y, desde D59, la cuenta de destino; falta llevarlo a contabilidad.
4. **Comercializar el ERP:** si se vende a terceros como sistema de facturación electrónica, hay obligaciones
   para proveedores (según la especificación, resolución del SRI publicada en jul. 2026). Hay que
   verificarlo con un asesor antes de vender.

---

## 5. Hoja de ruta propuesta

No se reescribe el POS: cada fase parte de lo que ya funciona, con pruebas y aprobación.

| Fase | Entrega | Estado |
|---|---|---|
| 0 · Auditoría | Este documento (§4) | ✅ |
| A · Rediseño de la pantalla | Tres niveles, menú «Más», acciones contextuales, cerrar caja protegido, F1/F12; interfaz de escritorio teclado/ratón sin modo táctil; descuentos con supervisor (`F8`/`Shift+F8`) y vendedor por venta | ✅ D57, D63, D71 |
| B · Panel del cliente | Segunda pantalla **100 % pasiva (solo lectura)**: bienvenida con marca/combos, carrito con miniaturas y ahorro, cobro en vivo en vista dividida y confirmación final; sin servidor ni datos internos | ✅ D58, D71 |
| C · Caja profesional | Cuentas de dinero, comisión y cuenta por forma de pago, cuadre de cada forma al cerrar, «Cuadre y cuentas» en el ERP, supervisor por sucursal | ✅ D59 |
| D · Facturación Ecuador | Módulo `/sri` (XML, firma `.p12`, SOAP SRI, RIDE, emisión automática opcional) listo para `.p12` + datos reales del SRI en ticket POS cuando `status = 'authorized'` | 🟡 D65, D70 |
| E · Posventa y comercial | Cambio de producto con vale, defectuoso a dañados, cupones y combos, historial del cliente | ✅ D60 |
| F · Sin conexión parcial | Caché del catálogo, cola local con UUID e idempotencia, sincronización y conciliación; política de contingencia de stock | ✅ D61 |
| G · Hardware | Agente local autenticado: ESC/POS, cajón, balanza en vivo, matriz de dispositivos e instalador gráfico de Windows en 1 clic | ✅ D62, D68 |
| H · Consolidación | Tablero visual del POS en `/reports?tab=pos`, contabilidad automática en `/accounting`, documentación actualizada | ✅ D68, D69 |

**Fuera de la primera versión:** restaurante (mesas, comandas), delivery, fidelización avanzada, app de
vendedores, varios adquirentes bancarios, franquicias, analítica predictiva, recetas, marketplaces.
«Pedido convertido en factura» espera a la fase D.

---

## 6. Criterios de aceptación

### 6.1 Escenarios obligatorios

| Escenario | Esperado | Hoy |
|---|---|---|
| Escanear producto / repetido | Se agrega / sube la cantidad | ✅ probado |
| Producto agotado | Aplica la política (bloquear o vender sin stock pendiente) | ✅ probado |
| Precio vencido | No se usa | ✅ probado (vigencias D50) |
| Descuento no autorizado | Se bloquea | ✅ probado |
| Pago mixto | Cuadra | ✅ probado |
| Doble clic en cobrar | Una sola venta | ✅ probado (idempotencia) |
| Cierre de caja | Cuadra movimientos | ✅ probado |
| Devolución parcial | Revierte cantidades e importes | ✅ probado |
| Dos cajeros, última unidad | Control de concurrencia | ✅ (bloqueo de filas) — falta prueba explícita |
| Pérdida / vuelta de Internet | Conserva y sincroniza sin duplicar | ✅ probado (D61) |
| Rechazo del SRI | Guarda el error y permite gestionarlo | ❌ fase D |

### 6.2 Prueba integral principal

Crear producto con SKU y código → stock en bodega → abrir caja → cliente → escanear dos productos → lista
de precios y descuento permitido → IVA → cobrar efectivo + transferencia → **comprobante SRI en pruebas y
RIDE** → salida de inventario → movimientos financieros **y contables** → cerrar caja con arqueo.
Hoy se cumple todo salvo SRI/RIDE y asientos contables.

### 6.3 Para el rediseño (fase A)

- Ninguna función actual se pierde: todas siguen accesibles en ≤ 2 clics o con su atajo.
- Con carrito vacío no hay acciones de línea ni «Cancelar venta».
- «Cerrar caja» no aparece en el nivel 1 ni 2.
- Funciona en escritorio (1366×768) y tableta (1024×768) en ambos modos.
- Las pruebas siguen pasando (136 con la de D57); tipos y lint limpios.

---

## 7. Dónde está el código

| Parte | Ruta |
|---|---|
| Pantalla de venta | `frontend/src/app/(pos)/pos/_components/Register.tsx` |
| Diálogos (cobro, caja, esperas, devoluciones, cotización, garantía) | `frontend/src/app/(pos)/pos/_components/*Dialog*.tsx` |
| Ticket y reportes impresos | `frontend/src/app/(pos)/pos/_components/Printable.tsx` |
| Contratos del frontend | `frontend/src/app/(pos)/pos/pos-api.ts` |
| Menú «Más» | `frontend/src/app/(pos)/pos/_components/MoreMenu.tsx` |
| Pantalla del cliente (pasiva) | `frontend/src/app/(pos)/pos/display/page.tsx`, `display.module.css` y `customer-display.ts` (canal) |
| Administración (ERP) | `frontend/src/app/(erp)/cash-registers/`; cupones y combos en `frontend/src/app/(erp)/products/promotions/` |
| Tablero de reportes POS (ERP) | `frontend/src/app/(erp)/reports/PosDashboardReport.tsx` y `backend/src/pos/pos-reports.*` |
| Contabilidad automática (ERP) | `frontend/src/app/(erp)/accounting/page.tsx`, `backend/src/accounting/` y `data/migrations/20270105_accounting.sql` |
| Facturación electrónica SRI (ERP) | `frontend/src/app/(erp)/sri/page.tsx`, `backend/src/sri/` y `data/migrations/20270106_sri_electronic.sql` |
| Cupones, combos e historial | `backend/src/pos/pos-commercial.*`, `frontend/src/app/(pos)/pos/_components/CommercialDialogs.tsx` |
| Sin conexión | `backend/src/pos/pos-offline.*`, `frontend/src/app/(pos)/pos/offline.ts`, `_components/OfflineDialogs.tsx`, `frontend/src/app/(erp)/cash-registers/OfflineSalesTab.tsx` |
| Hardware e instalador Windows | `agent/` (`Instalar-Agente-POS.bat`, `instalar-windows.ps1`, `README.md`), `backend/src/pos/pos-devices.*`, `frontend/src/app/(pos)/pos/hardware.ts`, `frontend/src/app/(erp)/cash-registers/DevicesTab.tsx` |
| Backend del POS | `backend/src/pos/` |
| Venta, stock y factura interna | `backend/src/sales/sales.repository.ts` |
| Pruebas | `backend/test/integration/*.int-spec.ts` |
| Diseño original (etapa 2) | `docs/pos/DISENO_POS.md` |
| Decisiones | `docs/DECISIONS.md` (D12–D71) |
