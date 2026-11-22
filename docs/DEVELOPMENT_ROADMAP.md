# Roadmap de desarrollo — ERP Ecuador

> Creado: 2026-11-22. Sustituye la §10 de `docs/frontend/FRONTEND_AUDIT.md`.
> Visión funcional: [ERP_Ecuador_especificacion_maestra.md](ERP_Ecuador_especificacion_maestra.md).
> Decisiones técnicas: [DECISIONS.md](DECISIONS.md).

## Alcance autorizado

El 2026-11-22 el propietario autorizó modificar **backend, base de datos y frontend** según lo necesite el proyecto (antes solo frontend). Siguen vigentes las demás reglas de trabajo:

- No eliminar funcionalidades existentes ni romper contratos de API sin plan de migración.
- No instalar dependencias sin autorización.
- Cada etapa se presenta, se explica y **se aprueba antes de implementarse**; no se avanza sola de una etapa a la siguiente.
- Las reglas legales (IVA, retenciones, nómina, SRI) nunca se escriben como constantes en el código: son parámetros con fuente, vigencia y revisión profesional.

## Producto

Un solo sistema con dos aplicaciones sobre el mismo núcleo (sesión, empresa, permisos, productos, clientes, inventario):

| Aplicación | Ruta | Para quién | Experiencia |
|---|---|---|---|
| **Back-office** | `/dashboard`, `/sales`, `/inventory`… | Gerencia, compras, bodega, finanzas, contabilidad | Menú lateral por familias, tablas y formularios densos |
| **POS** | `/pos` | Cajeros | Pantalla completa, táctil, atajos de teclado, flujo de cobro en pocos pasos |

Los módulos se organizan en las 5 familias de la especificación maestra (Plataforma, Empresarial, Operaciones, Ecuador, Ecosistema) mediante un **registro de módulos** único que alimenta el menú, el Setup y la activación por empresa. Los módulos aún no construidos existen en el registro como *planificados*.

## Estado de partida (verificado)

| Área | Estado |
|---|---|
| Frontend | Fase 0 cerrada: auditoría, línea base, correcciones rápidas (commits `cd11be3`, `67eb699`, `8b5acdb`) |
| Backend | NestJS 11 + `pg` con SQL directo; migraciones SQL versionadas en `data/migrations`; permisos por rol/empresa (`role_permissions`) |
| Aislamiento multiempresa | **Incompleto (P0)**: `stock-movements.repository.ts` no filtra por empresa; varios repositorios lo hacen solo en parte. Corregido en Importaciones y facturas internas |
| POS | Carrito dentro de `/sales`; varias formas de pago, vuelto, IVA por producto; genera **registro interno**, no comprobante SRI. **No existe caja** (apertura, cierre, arqueo) |
| Finanzas | Resumen y gastos. Sin CxC/CxP formales, bancos ni conciliación |
| Contabilidad, RR. HH./nómina | No existen |
| Pruebas | Backend: solo pruebas de ejemplo. Frontend: ninguna |
| Entorno | Docker instalado, **daemon apagado**: hace falta iniciar Docker Desktop para probar backend y base de datos |

## Etapas

Cada etapa termina con: build y tipos en verde, pruebas de la etapa, verificación en la app y documentación actualizada.

### Etapa 1 — Fundaciones compartidas
*Estado (2026-11-22): **completada**. Frontend: commits `c64fbf4`, `cbc90f0`. Backend: aislamiento multiempresa revisado en todo el inventario estático (9 fugas corregidas) con 36 pruebas de integración, y flujos de recepción, transferencias y despacho funcionando de punta a punta — ver `docs/backend/ISOLATION_AUDIT.md` §5.5. Ventas revisada para la Etapa 2.*
*Base para todo lo demás. Sin ella, cada módulo nuevo repetiría los problemas actuales.*

Frontend
- Formatear el código comprimido (commits solo de formato, sin cambio de comportamiento).
- Tokens de diseño y componentes base: Button, Field, DataTable, Modal/Dialog accesible (reemplaza `alert/confirm`), Badge, PageHeader, KpiCard, Tabs, EmptyState, Toast.
- Cliente HTTP único `lib/api/client.ts`: token, 401 (reemplaza el interceptor temporal), errores, idempotencia.
- Registro de módulos por familias + layouts `app/(erp)` (shell persistente) y `app/(pos)` (pantalla completa).

Backend y datos
- Infraestructura de pruebas de integración contra PostgreSQL de prueba.
- **Aislamiento multiempresa/sucursal (P0)**: inventario repositorio por repositorio, corrección y pruebas que demuestren que una empresa no ve datos de otra.

Criterio de salida: navegación completa en el nuevo shell sin pérdida de funciones; pruebas de aislamiento en verde.

### Etapa 2 — POS profesional
*Primer módulo nuevo, porque el propietario lo pidió y porque la caja es también el inicio de tesorería.*

- Backend: sesiones de caja por punto de venta (apertura con fondo, ventas, ingresos/egresos de efectivo, cierre con arqueo y diferencia, reportes X/Z), permisos `pos.*`, auditoría.
- Ventas del POS enlazadas a la sesión de caja y a la sucursal; mismo registro interno de factura que hoy (sin SRI).
- Frontend `/pos`: búsqueda rápida y lector de código de barras, carrito, cliente/consumidor final, pagos mixtos, vuelto, impresión de ticket interno, apertura/cierre de caja.
- El carrito actual de `/sales` sigue funcionando hasta que el POS nuevo lo sustituya con aprobación.

### Etapa 3 — Back-office de la importadora
Reconstruir sobre las fundaciones los módulos existentes, de menor a mayor riesgo: Perfil/Configuración → Dashboard → Clientes → Proveedores → Productos → Ventas → Compras → Importaciones y costeo → Inventario → Recepción/Almacenaje/Despacho/Transferencias/TMS (idempotencia) → Seguridad. Incluye el **Setup empresarial** (4 dimensiones de la especificación).

### Etapa 4 — Tesorería
Cajas y bancos, cuentas por cobrar y por pagar con vencimientos, anticipos, cobros y pagos, conciliación bancaria, flujo de caja. Consume las sesiones de caja de la Etapa 2.

### Etapa 5 — Contabilidad
Plan de cuentas configurable, motor contable por eventos (venta, compra, inventario, importación, cobro, pago), diario, mayor, balances y estados financieros, centros de costo, períodos y cierres. Validación con contador.

### Etapa 6 — RR. HH. y nómina
Expediente, contratos, novedades y asistencia primero; cálculos de nómina con parámetros vigentes y revisión laboral antes de producción.

### Etapa 7 — Controles transversales y ecosistema
Protección de datos (LOPDP), documentos y retención, workflows y notificaciones, BI, API e integraciones.

### Etapa 8 — Motor tributario y SRI (al final)
Matriz validada con asesor tributario; establecimientos y puntos de emisión; motor de reglas con vigencias; comprobantes electrónicos (XML, firma, transmisión, autorización, contingencias), notas, retenciones, guías; conservación de evidencias. Se mantiene planteado desde ahora en el registro de módulos y en el modelo de datos (p. ej. `invoice_number` reservado para el número SRI), sin activarse antes.

## Fuera de alcance hasta nueva decisión
Integración automática con ECUAPASS; producción, mantenimiento, proyectos y marketplace (quedan como *planificados* en el registro).
