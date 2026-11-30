# Etapa 2 — Diseño del POS (para aprobación)

> 2026-11-22 · Decisiones D12 (sesiones de caja) y D16 (numeración de ventas).
> Estado: **aprobada** por el propietario el 2026-11-22, con las cuatro recomendaciones:
> A) serie por sucursal · B) rol `cajero` nuevo · C) no se anula una venta de una sesión cerrada (se usa Devoluciones) · D) sin crédito en el POS.

## 1. Punto de partida (verificado en el código y en la base real)

| Tema | Estado actual |
|---|---|
| Venta | `SalesRepository.createTransaction`: valida cliente, lista de precios y unidades; descuenta stock por FEFO en las bodegas físicas de la sucursal; registra pagos y crea la factura interna (`INT-MATRIZ-2026-00000001`, sin SRI). La usa el carrito de `/sales`. |
| Número de venta | `VTA-AAAA-NNNN` con `COUNT(*)` de **todas** las empresas del año y `UNIQUE (sale_number)` global (D16). Un candado por año evita la colisión, pero serializa las ventas de todas las empresas y comparte la numeración. |
| Caja | No existe. `sales` ya tiene `pos_terminal` (texto libre) y `cashier_id`, sin uso real. |
| Pagos | `sale_payments` con `cash`, `card`, `transfer`, `mobile_payment`. No se guarda el efectivo entregado ni el vuelto. El pago no puede superar el total. |
| Fecha | `sale_date` llega del navegador. La empresa tiene `timezone = America/Guayaquil`. |
| Permisos | `permission_catalog` + `role_permissions` por empresa y rol; `sales.read/create/payments/cancel`. No hay rol de cajero; existe el rol `sales`. |
| Auditoría | `audit_logs` (actor, acción, recurso, cambios). |
| Datos reales | 0 ventas, 1 sucursal (`MATRIZ`), 1 empresa: cambiar la numeración no tiene riesgo de migración. |
| Frontend | `/pos` es un marcador a pantalla completa (Etapa 1). `/sales` tiene el carrito actual (2.053 líneas). |

**Hallazgo a decidir aparte (D15):** los 16 productos tienen `iva_rate = 13` y la columna tiene `DEFAULT 13`. La tarifa general del IVA en Ecuador es **15 %** desde abril de 2024. El POS mostrará el IVA del producto tal como esté; conviene corregir los productos antes de vender en serio.

## 2. Numeración de ventas (D16)

**Propuesta**: contador transaccional por empresa, sucursal y año, igual que la factura interna.

- Tabla `sale_number_sequences(company_id, branch_id, document_year, last_sequence)` con `INSERT … ON CONFLICT DO UPDATE … RETURNING` dentro de la transacción de la venta. Sin `COUNT(*)` ni candado global: dos cajas no chocan y cada empresa tiene su propia serie.
- Formato `VTA-{SUCURSAL}-{AAAA}-{000001}` → `VTA-MATRIZ-2026-000001`.
- `UNIQUE (company_id, sale_number)` reemplaza a `UNIQUE (sale_number)`.
- El año sale de la **fecha de negocio del servidor** en la zona horaria de la empresa, no del navegador.
- Aplica a las dos entradas de venta (carrito de `/sales` y POS), porque comparten `createTransaction`.

**Decisión A — ¿una serie por sucursal o por caja?**
- **Por sucursal (recomendado)**: simple; la caja queda registrada en la venta. La numeración tributaria del SRI (establecimiento–punto de emisión, `001-001-000000123`) es otro número que llegará en la Etapa 8, y para eso cada caja reserva desde ya su código de punto de emisión.
- Por caja: imita al SRI desde ahora, pero duplica lo que hará la factura electrónica.

## 3. Cajas y sesiones (D12)

### Modelo de datos (migración nueva)

| Tabla | Para qué | Campos clave |
|---|---|---|
| `pos_terminals` | Cada caja física de una sucursal | `company_id`, `branch_id`, `code` (`CAJA-01`), `name`, `emission_point` (reservado SRI, `001`), `is_active` |
| `cash_sessions` | Un turno de un cajero en una caja | `terminal_id`, `cashier_id`, `status` (`open`/`closed`), `opened_at`, `opening_float`, `closed_at`, `closed_by`, `expected_cash`, `counted_cash`, `difference`, `count_detail` (billetes y monedas), `closing_notes`, `z_number` |
| `cash_movements` | Ingresos y egresos manuales de efectivo | `session_id`, `type` (`cash_in`/`cash_out`), `amount`, `reason`, `created_by` |
| `sales` | Enlace con la caja | `cash_session_id`, `pos_terminal_id` (se conservan `pos_terminal` y `cashier_id`) |
| `sale_payments` | Vuelto | `tendered_amount` (efectivo entregado); vuelto = entregado − aplicado |

**Reglas (en base de datos y en backend):**
1. Una sola sesión abierta por caja y una sola por cajero (índices únicos parciales).
2. No se vende en el POS sin sesión abierta del propio cajero en esa caja.
3. Una sesión cerrada es **inmutable**: ventas, pagos y movimientos ya no cambian. Las correcciones posteriores van por devoluciones o ajustes auditados.
4. **Efectivo esperado** = fondo inicial + pagos en efectivo de las ventas de la sesión − ventas anuladas en la sesión + ingresos − egresos.
5. Al cerrar se registra lo contado (por denominación de USD) y la diferencia; la Z recibe un número correlativo por caja.
6. Todo lo sensible queda en `audit_logs`: apertura, cierre, ingresos/egresos, anulaciones, cierre forzado.

### Reportes
- **X** (en cualquier momento, no cierra): ventas, anulaciones, totales por forma de pago, ingresos/egresos, efectivo esperado.
- **Z** (al cerrar, numerado, imprimible): lo mismo más contado, diferencia y responsable. Prueba de aceptación: la Z coincide con la suma de ventas por forma de pago.

### Venta desde el POS
- Endpoint propio `POST /api/pos/sales` que reutiliza `createTransaction` y además: exige sesión abierta, toma sucursal y caja de la sesión, usa la fecha del servidor, registra el vuelto y exige **pago completo**.
- **Idempotencia** (`Idempotency-Key`, ya existe en logística): un doble clic o un reintento por mala red no crea dos ventas.
- Consumidor final por defecto (sin cliente); se puede elegir un cliente.
- Ticket interno imprimible (80 mm) desde el navegador, con el número de venta y la factura interna (no es comprobante SRI).

### Anulación
- Dentro de la sesión abierta: con permiso `pos.void` (supervisor) y motivo; revierte stock (lógica actual) y la venta deja de contar en el efectivo esperado.
- **Decisión C — después del cierre**: **bloquear** la anulación de una venta de una sesión cerrada (recomendado) y usar Devoluciones, que ya existe. Hoy `cancel` no lo impide.

## 4. Permisos

| Permiso | Para | Roles por defecto |
|---|---|---|
| `pos.access` | Entrar al POS y vender | `sales`, `admin`, `erp_admin`, `jefe_ventas` |
| `pos.session` | Abrir y cerrar su propia sesión | igual |
| `pos.cash_movement` | Ingresos y egresos de efectivo | igual |
| `pos.void` | Anular una venta de la sesión abierta | `admin`, `erp_admin`, `jefe_ventas` |
| `pos.reports` | Ver todas las sesiones y sus reportes X/Z | `admin`, `erp_admin`, `jefe_ventas`, `gerente_general`, `contador`, `auditor` |
| `pos.supervise` | Forzar el cierre de una sesión abandonada | `admin`, `erp_admin`, `jefe_ventas`, `gerente_general` |
| `pos.terminals` | Crear y editar cajas | `admin`, `erp_admin` |

**Decisión B — ¿rol `cajero` nuevo?** Recomendado: **sí**, un rol `cajero` con solo `pos.access`, `pos.session` y `pos.cash_movement`, para no dar al cajero los permisos del rol `sales` (cotizaciones, listados, clientes).

## 5. Pantalla `/pos` (pantalla completa)

1. **Apertura**: elegir caja (si hay más de una) y fondo inicial.
2. **Venta**: buscador siempre enfocado (código de barras, SKU o nombre), carrito con cantidades y unidades, cliente (consumidor final por defecto), totales con IVA.
3. **Cobro**: pagos mixtos, cálculo de vuelto, confirmación; atajos de teclado (F2 buscar, F9 cobrar, Esc cancelar).
4. **Ticket**: impresión con CSS de 80 mm.
5. **Caja**: ingreso/egreso, reporte X, cierre con conteo por denominación y Z imprimible.
6. Usa el sistema de diseño y el cliente HTTP de la Etapa 1. Sin modo sin conexión en esta etapa.

El carrito de `/sales` sigue funcionando sin cambios (salvo el nuevo formato de número) hasta que apruebes sustituirlo.

**Decisión D — ¿ventas a crédito en el POS?** Recomendado: **no** en esta etapa; el POS exige pago completo y las ventas a crédito siguen en `/sales`. Se reconsidera con Tesorería (Etapa 4).

## 6. Sub-etapas, cada una con pruebas y aprobación

| # | Entrega | Verificación |
|---|---|---|
| 2.1 | Numeración D16 (migración + `createTransaction`) — **hecha** (§8) | ventas concurrentes sin números repetidos; dos empresas con su propia serie |
| 2.2 | Cajas, sesiones, movimientos, permisos y auditoría (backend) — **hecha** (§8) | una sesión por caja y por cajero; sesión cerrada inmutable; aislamiento entre empresas |
| 2.3 | Venta POS, vuelto, idempotencia, anulación, reportes X/Z — **hecha** (§8) | apertura → ventas mixtas → anulación → cierre con diferencia; Z = suma por forma de pago; reintento con la misma clave no duplica |
| 2.4 | Pantalla `/pos` — **hecha** (§8) | flujo completo en el navegador (escritorio y tableta), impresión del ticket |
| 2.5 | Migración en la base real (respaldo → ensayo → aplicación) — **hecha** (§8) | backend arranca; venta de prueba en una caja real (hecha sobre la copia de ensayo: la base real no tiene stock) |

## 7. Fuera de alcance de esta etapa
SRI y factura electrónica (Etapa 8), tesorería y depósitos bancarios (Etapa 4), asientos contables (Etapa 5), modo sin conexión, lectores de tarjeta integrados, cajón de dinero y balanzas.

## 8. Registro de avance

### 2.1 Numeración de ventas (2026-11-22)

- Migración `20261124_sale_number_sequences.sql`: tabla `sale_number_sequences`; `UNIQUE (company_id, sale_number)` en lugar de `UNIQUE (sale_number)`; `sale_number` pasa de `VARCHAR(20)` a `VARCHAR(40)` (el formato nuevo ocupa hasta 28 caracteres).
- `SalesRepository.createTransaction`: número `VTA-{SUCURSAL}-{AAAA}-{000001}` con `INSERT … ON CONFLICT DO UPDATE … RETURNING`; se quitan el `COUNT(*)` global y el candado por año compartido entre empresas. El año y, si no llega `sale_date`, la fecha de la venta salen de la fecha de negocio de la empresa (`companies.timezone`).
- El carrito de `/sales` no cambia: sigue enviando su fecha y recibe el número nuevo.
- Pruebas `sale-numbering.int-spec.ts` (4/4, 40/40 en total): 8 ventas simultáneas → 8 números distintos y consecutivos sin errores; las ventas de A no mueven la serie de B; fecha de negocio en America/Guayaquil; unicidad por empresa en la base de datos.
- **Base real**: migración aplicada el 2026-11-22. Respaldo `backups/importadora-premigracion-20261122-170011.dump` (172 tablas con datos) → ensayo en `importadora_restore_ensayo` (contador 1 → 2, columna de 40, restricción por empresa; transacción deshecha; copia eliminada) → aplicación con `scripts/init-db.js`: 47/47 migraciones, 173 tablas, usuarios (2), productos (16) y ventas (0) sin cambios. El backend arranca contra la base real (325 rutas, sin errores; `GET /api/sales` sin token → 401).

### 2.2 Cajas, sesiones y movimientos (2026-11-22)

- Migración `20261125_pos_cash_sessions.sql`: `pos_terminals`, `cash_sessions`, `cash_movements`; `sales.cash_session_id` y `sales.pos_terminal_id`; `sale_payments.tendered_amount`. Índices únicos parciales (una sesión abierta por caja y por cajero) y trigger `pos_guard_closed_session` (sesión cerrada inmutable; movimientos que no se editan ni borran; no se asignan ventas a una sesión cerrada), que protege también contra SQL directo. Permisos `pos.*`, rol `cajero` y una caja `CAJA-01` (punto de emisión 001) por sucursal activa.
- Ajuste al diseño: `pos.reports` (ver todas las sesiones y reportes) queda separado de `pos.supervise` (forzar cierre), para que `contador` y `auditor` lean sin poder cerrar.
- Módulo `backend/src/pos`, rutas `/api/pos`:

| Ruta | Permiso | Qué hace |
|---|---|---|
| `GET /terminals` | `pos.access` | Cajas de la sucursal (todas para administradores) con su sesión abierta |
| `POST /terminals`, `PATCH /terminals/:id` | `pos.terminals` | Crear y editar cajas; no se desactiva una caja con sesión abierta |
| `GET /sessions/current` | `pos.access` | Sesión abierta del cajero con su reporte X, o `null` |
| `POST /sessions` | `pos.session` | Abrir sesión con fondo inicial |
| `POST /sessions/:id/movements` | `pos.cash_movement` | Ingreso/egreso en la propia sesión; el egreso no supera el efectivo esperado |
| `GET /sessions/:id/report` | `pos.access` | Reporte X o Z de la propia sesión (de cualquiera con `pos.reports`) |
| `POST /sessions/:id/close` | `pos.session` | Cierre con total o conteo por denominación; exige motivo si hay diferencia; asigna Z |
| `POST /sessions/:id/force-close` | `pos.supervise` | Cierre de una sesión ajena, con motivo obligatorio |
| `GET /sessions` | `pos.reports` | Listado de sesiones |

- Auditoría explícita en `audit_logs` (`pos.open`, `pos.cash_in`, `pos.cash_out`, `pos.close`, `pos.force_close`) con fondo, importes, esperado, contado, diferencia y Z, además del registro automático de cada petición.
- Pruebas `pos-sessions.int-spec.ts` (12/12, 52/52 en total, repetibles): cajas y sus duplicados; el cajero no crea cajas; una sesión por caja y por cajero; validación del fondo; ingresos/egresos; X = fondo + efectivo de ventas no anuladas + ingresos − egresos; un cajero no ve la sesión de otro; cierre con diferencia y motivo; inmutabilidad por API y por SQL; conteo por denominación y Z correlativa; cierre forzado por supervisor; aislamiento entre empresas.
- Hallazgo: `audit_logs.action` es `VARCHAR(16)`; las acciones del POS usan nombres cortos.
- **Base real**: aplicada el 2026-11-29 (ver 2.5).

### 2.3 Venta, anulación, ticket y búsquedas (2026-11-22)

- `SalesRepository.createTransaction` se divide: `createInTransaction(client, …)` contiene la lógica de la venta (precios, FEFO, IVA, numeración, factura interna) sin abrir ni cerrar la transacción. El carrito de `/sales` sigue usando `createTransaction`, que la envuelve; su comportamiento no cambia. Lo mismo con `cancel` → `cancelInTransaction`.
- Venta del POS (`POST /api/pos/sales`, `pos.access`, cabecera `Idempotency-Key` obligatoria), en una sola transacción: registra la clave de idempotencia, bloquea la sesión abierta del cajero con `FOR SHARE` (no se puede cerrar la caja a mitad de una venta), vende con la sucursal y la caja de la sesión y la fecha de negocio del servidor, exige el pago completo y guarda el efectivo entregado (`tendered_amount`, solo en efectivo, ≥ importe). Un reintento con la misma clave devuelve la misma venta (`replayed: true`); con otros datos, 409.
- Anulación (`POST /api/pos/sales/:id/void`, `pos.void`, motivo obligatorio): solo mientras la sesión de la venta siga abierta (decisión C); revierte el stock, guarda `voided_at`, `voided_by`, `void_reason` (migración `20261126_pos_sales.sql`) y deja `pos.void` en `audit_logs`.
- Back-office: `PATCH /api/sales/:id/cancel` rechaza las ventas del POS (se anulan desde el POS o, cerrada la caja, por Devoluciones) y `POST /api/sales/:id/payments` no admite pagos sobre ventas del POS. **Corrección de paso**: `addPayment` no validaba el pago (aceptaba montos negativos, métodos inválidos y pagos por encima del saldo); ahora valida monto > 0, método y saldo pendiente.
- Ticket (`GET /api/pos/sales/:id`): empresa, sucursal, caja, cajero, cliente (o "Consumidor final"), líneas con IVA, pagos con efectivo entregado y vuelto, y número de factura interna. Lo ve el cajero de la sesión o quien tenga `pos.reports`.
- Búsquedas para el cajero, que no tiene acceso a Productos ni Clientes: `GET /api/pos/catalog?q=` (código de barras o SKU exactos primero, luego nombre; con el stock disponible en la sucursal de la caja) y `GET /api/pos/customers?q=` (clientes activos, mínimo 2 caracteres).
- Pruebas `pos-sales.int-spec.ts` (11/11, 63/63 en total, repetibles): sin caja o sin clave no se vende; venta en efectivo con vuelto ligada a caja y stock; reintento idempotente; pago incompleto o efectivo entregado inválido sin dejar rastro; pagos mixtos; ticket y su acceso; catálogo y clientes; anulación por supervisor con stock devuelto y efectivo esperado corregido; back-office bloqueado; **la Z cuadra con la suma por forma de pago**; tras el cierre no se anula ni se vende; aislamiento entre empresas. Se verificó que las pruebas del pago completo fallan si se quita esa regla.
- **Base real**: aplicada el 2026-11-29 (ver 2.5).

### 2.4 Pantalla `/pos` (2026-11-22)

- `frontend/src/app/(pos)/pos/`: `page.tsx` (sin permiso / apertura / venta), `pos-api.ts` (contratos y llamadas), `register.module.css` y `_components/` (`OpenSession`, `Register`, `PaymentDialog`, `Dialogs` con ticket, ingreso/egreso, reporte X, cierre con Z y cliente, `Printable` con ticket y reportes de 80 mm).
- Venta: buscador siempre enfocado; el lector de código de barras (código + Enter) agrega el producto si hay coincidencia exacta; búsqueda por nombre con flechas y Enter; carrito con cantidades; cliente o consumidor final; atajos F2 (buscar) y F9 (cobrar).
- Cobro: el importe exacto viene de **`POST /api/pos/sales/preview`** (nuevo), que ejecuta la misma lógica de la venta en una transacción que siempre se deshace. Motivo: el IVA se redondea por lote y por línea en el backend; un total calculado en pantalla podía diferir en un centavo y la venta (que exige pago exacto) se habría rechazado. La vista previa no registra nada ni consume números (prueba incluida).
- Pagos mixtos, efectivo recibido con botones de billetes, vuelto. La `Idempotency-Key` se genera al cobrar y **se conserva mientras el carrito no cambie**: si la respuesta de una venta registrada se pierde, el reintento devuelve la misma venta.
- Ticket y reportes X/Z imprimibles (CSS `@media print` de 80 mm que imprime solo el ticket o el reporte). La impresión física no se probó: requiere el diálogo de impresión del sistema.
- El módulo `pos` del registro pasa a `available` con permiso `pos.access`; el login lleva al cajero (con `pos.access` y sin `dashboard.read`) directo a `/pos`.
- Sistema de diseño: `Dialog` enfoca el elemento marcado con `data-autofocus` tras `showModal()`. La prop `autoFocus` de React no funciona dentro de `<dialog>` (no deja el atributo en el DOM y `showModal()` mueve el foco al primer control).
- **Verificado en el navegador** (backend contra `importadora_test`, cajero de demostración): login → `/pos`; apertura con fondo $20; dos escaneos del mismo código suman cantidad; búsqueda por nombre; F9 → total exacto $33,64 (IVA por línea); recibido $40 → vuelto $6,36; ticket; reporte X ($53,64 esperado); egreso $3,64; cierre contando 2 × $20 + 1 × $10 = $50 → cuadra; Z N.º 1 con detalle y conteo; vuelta a la apertura; sesión recuperada al recargar; diseño en 1280 px y en 370 px (móvil).
- Corregido durante la prueba: grilla de denominaciones que desbordaba el diálogo de cierre; "−$0,00" en egresos nulos; foco del campo "Recibido".

**Hallazgos (no corregidos en esta etapa):**
- **Horas desplazadas 5 h en el sistema**: ~30 columnas `created_at` (sales, sale_payments, invoices, products, customers, stock_movements…) son `timestamp without time zone` y guardan la hora UTC de la base; el navegador las interpreta como hora local. El ticket del POS ya convierte (`AT TIME ZONE 'UTC'`, con prueba). La corrección general es una migración a `timestamptz` (afecta a otros módulos).
- `ThemeProvider` pide `/api/company/settings` para los colores de la empresa; el cajero no tiene ese permiso (403 en consola) y ve el tema por defecto.
- `npx eslint` reporta un error previo en `AuthProvider.tsx` (setState dentro de un efecto al restaurar la sesión); ya estaba en el último commit.

### 2.5 Migración en la base real (2026-11-29)

- Conteo previo de la base real: 47 migraciones, 173 tablas; usuarios 3, productos 16, clientes 0, ventas 0, 1 empresa, 1 sucursal.
- Respaldo `backups/importadora-premigracion-20261129-190707.dump` (731 KB, 173 tablas con datos, legible con `pg_restore -l`). Se hizo con los mismos pasos de `scripts/backup-db.ps1` desde bash, porque el script se colgaba al llamarlo desde las herramientas del asistente; desde una consola normal de PowerShell funciona como siempre.
- Ensayo en `importadora_restore_ensayo` (restaurado del respaldo) con `DATABASE_NAME=importadora_restore_ensayo node scripts/init-db.js`: se aplican `20261125_pos_cash_sessions.sql` y `20261126_pos_sales.sql`; 49 migraciones, 176 tablas; `CAJA-01` (punto de emisión 001), rol `cajero`, 7 permisos `pos.*` asignados según §4, 3 triggers de inmutabilidad y columnas de anulación en `sales`. Datos sin cambios.
- Prueba de aceptación sobre esa copia (backend compilado en el puerto 3002, cajero y supervisor temporales): apertura con $20 → catálogo con stock → vista previa $14,38 (IVA 15 % por línea) → venta en efectivo con vuelto → reintento con la misma `Idempotency-Key` sin duplicar → ticket → el cajero no puede anular, el supervisor sí → X: esperado $34,38 = 20 + 14,38, con la venta anulada fuera del efectivo → cierre sin diferencia con Z N.º 1 → sin sesión no se vende (409). Como la copia no tenía stock ni precios, se cargaron 10 unidades y precio de $12,50 en dos productos **solo en la copia**. La copia se eliminó al terminar.
- **Aplicación** en la base real con `node scripts/init-db.js`: 49/49 migraciones, 176 tablas; usuarios, productos, clientes y ventas sin cambios; `CAJA-01` creada. El backend compilado arranca contra la base real con 341 rutas (16 de `/api/pos`) y sin errores; sin token, `/api/sales` y `/api/pos/*` responden 401.
- No se hizo la venta de prueba en la base real, por dos motivos: habría gastado `VTA-MATRIZ-2026-000001` y la Z N.º 1 de la caja real, y además la base real **no tiene stock**, así que no hay nada que vender.

**Hallazgos de la 2.5:**
- **La base real no tiene inventario**: `inventory` y `product_batches` están vacías. El POS no puede vender hasta que entre mercadería por Recepción (o con una carga inicial de inventario).
- **Los datos de la base "real" parecen restos de pruebas**: los 16 productos son `SKU-TEST-…`, `SKU-CASO-C-…`, `SKU-CONC-…`, `SKU-A/B-…`, todos con precio 0 e IVA 13 %. Las bodegas `WH-T1-…`, `WH-T2-…` y `WH-QUAR-…` también parecen de pruebas, quizá de `scripts/run_enterprise_pilot.js` o `backend/scripts/run_acceptance_tests.js`. Hay que decidir si se limpian antes de cargar el catálogo real.
- `docker-compose.yml` usa el atributo `version`, que Docker ya ignora y por el que avisa en cada comando.

### 2.6 POS ecuatoriano: cliente, descuentos, espera e historial (2026-11-29)

Pedido del propietario: más funciones visibles del POS, pensadas para Ecuador.

- **Cliente desde la caja** (`POST /api/pos/customers`): cédula, RUC o pasaporte, validados con el dígito verificador mientras se escribe; reutiliza `CustomersService.create`, así que se aplican las mismas reglas y el mismo control de duplicados. Si lo que se buscó es una cédula (10 dígitos) o un RUC (13), el formulario se abre con el número ya puesto.
- **Límite de consumidor final**: parámetro `pos_settings.final_consumer_max_amount` (por defecto $50, con su fuente; D15). Por encima del límite, el cobro pide identificar al cliente y el backend rechaza la venta sin cliente.
- **Descuentos** por línea y general, en % o en $. El cajero aplica hasta `cashier_max_discount_percent` (por defecto 5 %). Por encima, un supervisor con el permiso nuevo `pos.discount` (admin, erp_admin, jefe_ventas, gerente_general) escribe su usuario y clave (`POST /api/pos/authorizations`). La autorización es de un solo uso, vence en 5 minutos, queda ligada a la venta y se registra en `audit_logs`. Tras 5 intentos fallidos en 10 minutos, se bloquea.
- **Lista de precios** por cliente (`GET /api/pos/price-lists`): se proponen las aprobadas y vigentes del cliente, de su segmento o generales.
- **Ventas en espera** (F4): se guardan en el navegador de la caja y se retoman con un clic. Se descartan al cerrar la caja.
- **Ventas del turno** (`GET /api/pos/sessions/:id/sales`): historial con reimpresión del ticket y anulación para quien tiene `pos.void`.
- Atajos: F2 buscar · F4 en espera · F7 cliente · F8 descuento general · F9 cobrar.
- Parámetros editables por API (`PATCH /api/pos/settings`, permiso `pos.terminals`). Su pantalla de configuración llegará con la limpieza del back-office.
- Migración `20261127_pos_settings_authorizations.sql`, aplicada en la base real (respaldo `backups/importadora-premigracion-20261129-192819.dump`) y en `importadora_test`.
- Verificación: compilación de backend y frontend, ESLint del POS, y en el navegador (base de pruebas): venta de $60,50 → pide cliente → alta con cédula → descuento del 10 % pide supervisor → cobro con vuelto → ticket con cliente y descuento → venta en espera → historial.
