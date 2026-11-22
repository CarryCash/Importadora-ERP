# Auditoría de aislamiento multiempresa (P0)

> Etapa 1 del roadmap · 2026-11-22 · Decisión D13.
> Objetivo: demostrar que una empresa no puede **ver** ni **modificar** datos de otra.

## 1. Cómo se prueba

### Base de pruebas separada
- Base `importadora_test` en el mismo contenedor PostgreSQL, propiedad del rol `erp_test`.
- `erp_test` **no tiene permisos** sobre la base real `importadora` (verificado: `permission denied for table users`).
- Credenciales en `backend/.env.test` (ignorado por git, generado con contraseñas aleatorias).
- `test/integration/setup-env.ts` aborta si `DATABASE_NAME` no termina en `_test`.
- La base se crea desde cero con `scripts/init-db.js`: las 45 migraciones se aplicaron limpias.

Recrear la base de pruebas (si se borra):

```powershell
cd backend
$env:DOTENV_CONFIG_PATH = ".env.test"; node -r dotenv/config scripts/init-db.js
```

### Ejecutar

```powershell
cd backend
npm run test:integration
```

### Estrategia (caja negra)
`test/integration/company-isolation.int-spec.ts`:

1. Se crean dos empresas con un administrador cada una (la B con roles y permisos copiados de la A).
2. La empresa B crea registros con un **marcador único** en el texto: por su API (clientes, proveedores, productos, gastos) o por SQL con su `company_id` explícito (bodegas, ventas, entregas).
3. **Escritura**: lo creado por la API de B queda con `company_id = B`. Importa porque varias tablas (`products`, `customers`, `suppliers`, `sales`, `expenses`, `imports`, `warehouses`, `quotes`) tienen `DEFAULT company_id = empresa A`: un `INSERT` que olvide la empresa escribiría en la A sin error.
4. **Lectura**: el administrador de A recorre **84 listados GET**; ninguna respuesta puede contener el marcador ni el usuario de B.
5. **Por id**: A no puede abrir clientes, proveedores, productos ni ventas de B, ni modificar sus entregas.

Una fuga se detecta sin importar en qué consulta SQL esté. Límite: solo cubre los tipos de dato sembrados (ver §4).

## 2. Fugas encontradas y corregidas

| # | Dónde | Problema | Corrección | Prueba |
|---|---|---|---|---|
| 1 | `GET /api/reports/dashboard` (`reports.service.ts`) | Las **16 consultas** del dashboard (ingresos, ventas del día, lotes críticos, stock bajo, mejores clientes, deudores, cotizaciones, proveedores, importaciones, flujo semanal…) sumaban datos de **todas las empresas** | `getDashboardData(companyId)`; cada subconsulta filtra por la empresa | listado sin marcador |
| 2 | `GET /api/logistics/deliveries/upcoming` | Entregas de todas las empresas | filtro `d.company_id` | listado sin marcador |
| 3 | `GET /api/logistics/stats` | Contadores de entregas e inventario total globales | filtro por empresa; el inventario se filtra por la empresa de su bodega | `inTransit` de A no cambia al crear entregas en B |
| 4 | `PATCH /api/logistics/deliveries/:id/status` y `/assign` | Modificaban una entrega **solo por id**: B podía cambiar entregas de A | `WHERE id AND company_id`; si no pertenece → **404** (no revela si existe) | A recibe 404 y la entrega de B no cambia |
| 5 | `WarehousesRepository.findAll` | Si no recibía empresa, devolvía las bodegas de todas | la empresa pasa a ser obligatoria | tipado |
| 6 | `POST /api/inventory/transfer` (`InventoryService.transferStock`) | La bodega **destino** no se validaba por empresa: A podía mover su stock a una bodega de B (inventario y saldo escritos en la bodega ajena) | se exige `warehouses.company_id = empresa` y bodega activa; si no → **404** | A recibe 404; el stock de B y el origen de A no cambian (falla sin la corrección) |
| 7 | `POST /api/storage/rules` (`StorageRepository.saveRule`) | `product_id` y `preferred_location_id` no se validaban por empresa: A podía crear reglas con productos o ubicaciones de B, y `GET /api/storage/rules` le mostraba su nombre y código | ambos deben ser de la empresa; si no → **404** | A recibe 404 y no se crea la regla (falla sin la corrección) |
| 8 | `POST /api/dispatch/waves` (`DispatchRepository.createWave`) | `assigned_to` aceptaba un usuario de otra empresa; quedaba en la ola y en los pedidos, y `GET /api/dispatch/waves` mostraba su nombre | debe ser miembro activo de la empresa; si no → **404** | A recibe 404 y no se crea la ola (falla sin la corrección) |
| 9 | `PATCH /api/tms/{vehicles,drivers,tariffs}/:id` (`TmsRepository.updateResource`) | `carrier_id` no se validaba al editar (sí al crear): A podía asignar un transportista de B, y el contexto de TMS le mostraba su nombre | el transportista debe ser de la empresa; si no → **404** | A recibe 404 y el recurso no cambia (falla sin la corrección) |

Se verificó que las pruebas **fallan sin las correcciones** (3 fallos al revertir logística) y pasan con ellas: **8/8**.

## 3. Revisión del módulo de Ventas (antes de la Etapa 2)

Pruebas: `test/integration/sales.int-spec.ts` (10/10). Se verificó que las de rutas **fallan sin la corrección**.

| Punto | Resultado |
|---|---|
| `GET /api/sales/quotes` y `/returns` respondían **500** | **Corregido.** `SalesController` se registraba primero y su `GET /api/sales/:id` capturaba "quotes"/"returns" como id (PostgreSQL rechazaba el UUID). Ahora los controladores de rutas fijas se registran antes y los `:id` usan `ParseUUIDPipe` (id inválido → 400). Las pantallas de cotizaciones y devoluciones vuelven a cargar. |
| Crear venta | Correcto: cliente, lista de precios, unidades e inventario se validan por empresa; el stock, además, por sucursal y bodega física. |
| Ver, anular y cobrar una venta | Correcto: `SELECT … AND company_id … FOR UPDATE` antes de actualizar. A no puede ver, anular ni cobrar ventas de B (prueba). |
| Cotizaciones | Correcto: producto y cliente por empresa; B no puede cotizar productos de A (prueba). Numeración por empresa con `pg_advisory_xact_lock`. |
| `ReturnsRepository.createReturn` | **Eliminado.** Código sin ruta que no validaba la empresa y habría creado devoluciones en la empresa por defecto. Las devoluciones reales van por `POST /api/logistics/returns`, acotado por empresa. |
| Numeración `sale_number` | **Pendiente (decisión D16, Etapa 2).** Ver §6. |

## 4. Revisado y correcto (otros)

- `sales`: `addPayment` y `cancel` validan la venta con `SELECT … AND company_id … FOR UPDATE` antes de los `UPDATE … WHERE id`.
- Acceso por id a clientes, proveedores, productos y ventas de otra empresa: no devuelve datos (prueba automática).
- Importaciones y facturas internas: corregidas en revisiones anteriores (`docs/FASE_0_analisis_requisitos_ecuador.md` §13–14).

## 5. Revisión del inventario estático (completa)

`docs/backend/isolation-scan-2026-11-22.txt` lista **82 consultas** que leen o modifican tablas con `company_id` sin mencionarlo, en 20 archivos. La mayoría son `UPDATE … WHERE id=$1` dentro de transacciones donde el registro **probablemente** se validó antes, pero muchas funciones del backend están comprimidas en líneas largas y la revisión automática por función no fue fiable. Se revisan **a mano, módulo por módulo**, con su prueba, antes de construir encima:

| Módulo | Consultas | Cuándo |
|---|---|---|
Decisión D13 (actualizada 2026-11-22): se revisan **en la Etapa 1**, en 4 lotes, en lugar de esperar a la Etapa 3.

| Lote | Módulo | Consultas | Estado |
|---|---|---|---|
| — | Ventas (`sales.repository.ts`, `returns`, `quotes`) | 10 | **Revisado** (§3) |
| 1 | Clientes, proveedores, seguridad, usuarios, inventario/FIFO/bodegas, logística (incidencias, expediciones, calidad/costos) | 19 | **Revisado** (§5.1) |
| 2 | Transferencias + almacenaje | 17 | **Revisado** (§5.2) |
| 3 | Despacho + recepción | 21 | **Revisado** (§5.3) |
| 4 | TMS + operaciones | 15 | **Revisado** (§5.4) |

### 5.1 Lote 1 (2026-11-22)

Clasificación: **FP** = falso positivo (la consulta ya filtra por empresa, o lo hace la consulta previa con `FOR UPDATE`; el escáner no lo vio por plantillas o líneas largas) · **Refuerzo** = era segura, se agrega `AND company_id` para que no dependa de la consulta previa · **Fuga** = corregida.

| Archivo:línea | Consulta | Resultado |
|---|---|---|
| `customers.repository.ts:164` | `UPDATE customers` (cambio de crédito) | Refuerzo (antes: `SELECT … company_id … FOR UPDATE`) |
| `customers.repository.ts:174`, `:176` | `UPDATE customer_contacts/addresses` | FP (`company_id` en el `WHERE`) |
| `suppliers.repository.ts:440` | `UPDATE suppliers` (aprobación) | FP |
| `security.service.ts:48` | `UPDATE approval_requests` (decidir) | Refuerzo |
| `security.service.ts:50` | `UPDATE user_invitations` (aceptar) | FP: se localiza por hash de token, sin sesión de empresa |
| `users.repository.ts:87` | `UPDATE user_sessions` | FP: por `user_id` del propio usuario |
| `users.repository.ts:92` | `DELETE login_attempts` > 90 días | FP: limpieza global intencional |
| `control-center.service.ts:51`, `:61` | `UPDATE logistics_incidents/assets` | FP |
| `expeditions.service.ts:32`, `:50` | `UPDATE` expediciones de importación/exportación | FP (`verify` + `company_id`) |
| `quality-costs.service.ts:46` | `UPDATE logistics_quality_inspections` | Refuerzo (fila recién insertada) |
| `quality-costs.service.ts:77` | `UPDATE tms_tariffs` | FP |
| `fifo.service.ts:126` | `UPDATE inventory_cost_layers` | Refuerzo (capas bloqueadas por empresa) |
| `fifo.service.ts:192`, `inventory.repository.ts:118` | listados de capas y saldos | FP (`WHERE` con `company_id` armado dinámicamente) |
| `warehouses.repository.ts:14` | `findById` sin empresa | Refuerzo: sin uso hoy; la empresa pasa a ser obligatoria. También `create`, que insertaba sin empresa (caía en la A por el `DEFAULT`) |
| `inventory.service.ts:221` | ubicación de la bodega destino | **Fuga #6** (§2) |

Pruebas: `company-isolation.int-spec.ts` → 11/11 (21/21 en total). Se agregó además una prueba de que la transferencia entre bodegas de la misma empresa sigue funcionando.

### 5.2 Lote 2 (2026-11-22)

Todas las operaciones de transferencias (`get`, `approve`, `ship`, `receive`, `cancel`) empiezan por `SELECT … FROM inventory_transfers WHERE id AND company_id … FOR UPDATE`; las líneas, eventos y recepciones cuelgan de esa cabecera (sus tablas no tienen `company_id`). Por eso no hay fugas, pero las consultas de inventario por id dependían solo de esa cadena.

| Archivo:línea | Consulta | Resultado |
|---|---|---|
| `transfers.repository.ts:47`, `:59` | líneas y recepciones del detalle | FP (cabecera validada) |
| `transfers.repository.ts:146`, `:200` | línea con producto (despacho/recepción) | FP (`ti.transfer_id` de la cabecera validada) |
| `transfers.repository.ts:114`, `:151`, `:206`, `:249` | inventario disponible/reservado/en tránsito por id | Refuerzo: además, la bodega debe ser de la empresa |
| `transfers.repository.ts:124`, `:167`, `:230`, `:256` | `UPDATE inventory_transfers` | Refuerzo (`AND company_id`) |
| `transfers.repository.ts:272`, `:275` | ocupación y medidas para la capacidad | FP (ubicación y lote ya validados) |
| `storage.repository.ts:36` | listado de inventario | FP (`w.company_id=$1`) |
| `storage.repository.ts:159`, `:175` | ocupación y categorías de la ubicación destino | FP (destino validado por empresa y bodega) |
| `storage.repository.ts` `saveRule` (no estaba en el escaneo) | `INSERT storage_rules` con ids del cuerpo | **Fuga #7** (§2) |

También se corrigieron dos fallos funcionales del módulo:
- **Recibir una transferencia respondía siempre 500** (`inconsistent types deduced for parameter $1`): el `UPDATE` usaba `$1` como estado y en `CASE WHEN $1='received'`. Ahora se pasa un booleano aparte.
- La nota del despacho decía «Despacho a undefined»: la consulta no traía el nombre de la bodega destino.

Pruebas: `transfers-storage.int-spec.ts` → 5/5 (26/26 en total): ciclo completo solicitar → aprobar → despachar → recibir en A; A no puede ver ni operar (aprobar, despachar, recibir, cancelar) una transferencia de B; reglas con producto o ubicación de B → 404; reglas propias siguen funcionando.

### 5.3 Lote 3 (2026-11-22)

Igual que en transferencias, despacho y recepción anclan cada operación en su cabecera validada por empresa (`fulfillment_orders`, `fulfillment_waves`, `goods_receipts`); sus tablas hijas no tienen `company_id`.

| Archivo:línea | Consulta | Resultado |
|---|---|---|
| `dispatch.repository.ts:49`, `:63`, `:67` | detalle del pedido (líneas, eventos, paquetes) | FP (cabecera validada) |
| `dispatch.repository.ts:81` | líneas de la venta | FP (venta validada por empresa) |
| `dispatch.repository.ts:138` | ¿pedido ya en una ola abierta? | FP (ids validados por empresa) |
| `dispatch.repository.ts:161` | líneas de la ola | FP (ola validada) |
| `dispatch.repository.ts:195`, `:295` | ocupación de la zona de despacho; inventario recogido | FP |
| `dispatch.repository.ts:150`, `:214`, `:215`, `:247`, `:338` | `UPDATE` de pedidos y olas | Refuerzo (`AND company_id`) |
| `dispatch.repository.ts` `createWave` (no estaba en el escaneo) | `assigned_to` del cuerpo | **Fuga #8** (§2) |
| `receiving.repository.ts:131` | ubicación de la bodega de tránsito | Refuerzo |
| `receiving.repository.ts:237` | líneas de la recepción | FP (cabecera validada) |
| `receiving.repository.ts:328`, `:359`, `:360`, `:361` | `UPDATE` del documento de origen y de la recepción | Refuerzo |
| `receiving.repository.ts:378`, `:387` | perfil del producto y ocupación de la ubicación | FP |

**Fallos funcionales encontrados y corregidos** (todos impedían completar el flujo):
- **Marcar un control de despacho** respondía 500 (`completed_by` recibía el parámetro como texto) → ningún pedido podía despacharse.
- **Confirmar la salida** respondía 500: el mismo error de `$1` usado como estado y en la comparación que tenía la recepción de transferencias.
- **Cerrar una recepción** respondía 500. La función `sync_goods_receipt_to_enterprise_fifo` (migración `20261122`, aplicada a la base real hoy) tenía 5 errores; se corrige en la migración `20261123_fix_goods_receipt_fifo_sync.sql`, que además cambia dos criterios por decisión del propietario (D17): bodega/ubicación/lote se toman del inventario real y las recepciones de transferencias no crean capas ni saldos.
- **Lotes**: el cierre crea en `inventory_lots` el lote de cada batch nuevo con el mismo id. Resuelve el 500 al transferir mercancía recibida (hallazgo del Lote 1) y la clave foránea de las capas FIFO.

Pruebas: `dispatch-receiving.int-spec.ts` → 5/5 (31/31 en total): cierre de recepción con lote, capa y saldo en la ubicación real, y transferencia posterior; A no puede ver, modificar ni cerrar una recepción de B; ola con responsable de B → 404; ciclo completo ola → picking → empaque → controles → salida; B no puede operar un pedido de A.

**Base real**: `20261123_fix_goods_receipt_fifo_sync.sql` aplicada el 2026-11-22 (ver §7).

### 5.4 Lote 4 (2026-11-22)

TMS y operaciones (devoluciones, conteos) anclan cada operación en su cabecera validada por empresa (`tms_trips`, `returns`, `logistics_inventory_counts`).

| Archivo:línea | Consulta | Resultado |
|---|---|---|
| `tms.repository.ts:60`, `:67`, `:68`, `:71` | paradas, incidentes, manifiesto y artículos del viaje | FP (viaje validado) |
| `tms.repository.ts:142`, `:192` | pedidos ya en un viaje abierto; pedidos no despachados | FP (pedidos validados por empresa) |
| `tms.repository.ts:195`, `:282` | `UPDATE tms_trips` (salida, cierre) | Refuerzo (`AND company_id`) |
| `tms.repository.ts` `resequence` (no estaba en el escaneo) | `UPDATE tms_trip_stops` por id | Refuerzo (`AND trip_id`) |
| `tms.repository.ts` `updateResource` (no estaba en el escaneo) | `carrier_id` del cuerpo | **Fuga #9** (§2) |
| `operations.repository.ts:66`, `:72` | unidades ya devueltas de una línea | FP (línea validada por empresa) |
| `operations.repository.ts:147` | líneas de la devolución | FP (devolución validada) |
| `operations.repository.ts:155`, `:161` | bodega de una ubicación ya validada por empresa | FP |
| `operations.repository.ts:201`, `:229` | líneas del conteo | FP (conteo validado) |

También se corrigió que el evento de salida de un viaje guardaba `plate: undefined` (la consulta no traía la placa).

Pruebas: `tms-operations.int-spec.ts` → 5/5 (36/36 en total): editar vehículo, conductor o tarifa con un transportista de B → 404; con uno propio sigue funcionando; B no puede editar recursos de A, ni ver u operar una devolución o un conteo de A.

### 5.5 Resultado

Las **82 consultas** del escaneo están revisadas, más las rutas que el escaneo no veía (ids que llegan del cuerpo de la petición). En total, **9 fugas corregidas**, todas con prueba que falla sin la corrección. **36 pruebas de integración** en verde. Criterio de salida de la Etapa 1 (aislamiento) cumplido.

Límite: las pruebas cubren los flujos y tipos de dato sembrados; un endpoint nuevo debe agregar su caso a `company-isolation.int-spec.ts` (listados) o a la prueba de su módulo.

## 6. Otros hallazgos (no son de aislamiento)

| Hallazgo | Impacto | Propuesta |
|---|---|---|
| `POST /api/finance/expenses` sin `date` responde **500** en lugar de 400 | Error de validación mal reportado | Validar el cuerpo |
| `sale_number` es `UNIQUE` **global** y se genera con `COUNT(*)` de todas las empresas | Numeración compartida entre empresas y **condición de carrera**: dos ventas simultáneas calculan el mismo número y una falla | **Corregido** en la Etapa 2.1 (D16): contador por empresa, sucursal y año y `UNIQUE (company_id, sale_number)` — `docs/pos/DISENO_POS.md` §8 |
| `POST /api/inventory/transfer` aceptaba cantidades negativas, cero o texto (una negativa **aumentaba** el origen; un texto concatenaba cantidades) | Inventario corrupto | **Corregido** en el Lote 1: cantidad > 0 o **400** (prueba) |
| La transferencia escribe `inventory_balances.lot_id = batch_id`; solo funciona con lotes que la migración `20261121` copió a `inventory_lots` con el mismo id. Recepción (`receiving.repository.ts:331`) crea `product_batches` sin su `inventory_lots` | Transferir mercancía recibida después de la migración responde **500** (violación de clave foránea) | **Corregido** en el Lote 3: el cierre de recepción crea el lote con el mismo id. Queda para la Etapa 3 unificar batch y lote |
| Columnas `company_id` con `DEFAULT` de la empresa A | Un `INSERT` sin empresa escribe silenciosamente en la A | Migración futura: quitar el `DEFAULT` cuando todos los `INSERT` estén revisados (la prueba de escritura lo vigila) |

## 7. Migraciones de la base real (2026-11-22)

- La base real `importadora` tenía 38 de 45 migraciones. Se aplicaron las 7 pendientes (proveedores enterprise, aprobación, evaluación/riesgo, controles de seguridad de proveedores, núcleo de inventario, cierres y centros de costo, numeración interna de facturas).
- Procedimiento: respaldo `backups/importadora-premigracion-20261122-131611.dump` → ensayo en una copia restaurada (`importadora_ensayo`, luego eliminada) → aplicación real en una sola transacción con `scripts/init-db.js`.
- Resultado: 45/45 migraciones, 172 tablas; usuarios, productos, clientes y proveedores sin cambios. El backend arranca sin errores.

## 8. Migración 20261123 en la base real (2026-11-22)

- Respaldo: `backups/importadora-premigracion-20261122-163707.dump` (172 tablas con datos, verificado con `pg_restore --list`). `scripts/backup-db.ps1` falló desde la sesión de Claude Code (PowerShell 5.1 con `docker compose exec`); se ejecutaron los mismos comandos con `docker exec`.
- Ensayo: restauración en `importadora_restore_ensayo`, migración aplicada y prueba de humo dentro de una transacción deshecha: cierre simulado con producto y bodega reales → capa con ubicación y lote, saldo físico y disponible = 4, movimiento `receipt`/`confirmed`. Copia eliminada.
- Aplicación real con `scripts/init-db.js`: 46/46 migraciones, 172 tablas; capas FIFO (43) y lotes (4) sin cambios (la migración solo reemplaza la función). El backend arranca contra la base real: 325 rutas, sin errores; ruta protegida sin token → 401.
