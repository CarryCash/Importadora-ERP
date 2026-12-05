-- Usuarios y permisos ordenados (D42, 2026-12-05, aprobado por el propietario).
-- 1. Se quitan del catálogo los permisos que ya no usa ninguna pantalla ni ruta (módulos retirados:
--    Transporte, Logística, Almacenamiento, devoluciones logísticas, aprobaciones y evaluaciones de
--    proveedores, FIFO paralelo) y los de Aprobaciones (sin uso). role_permissions se borra en cascada.
DELETE FROM permission_catalog WHERE permission_key IN ('approvals.manage','approvals.read','approvals.review','dispatch.pack','exports.logistics.manage','exports.logistics.read','imports.logistics.manage','imports.logistics.read','imports.receive','inventory.adjustments.approve','inventory.adjustments.request','inventory.audit.read','inventory.balances.read','inventory.counts.manage','inventory.fifo.adjust','inventory.fifo.read','inventory.kardex.read','inventory.movements.confirm','inventory.movements.create','inventory.reorder','inventory.reservations.manage','inventory.transfer','inventory.transfers.manage','logistics.read','logistics.write','logistics_assets.manage','logistics_automation.manage','logistics_control.read','logistics_costs.approve','logistics_costs.manage','logistics_costs.read','logistics_costs.reconcile','logistics_docks.manage','logistics_incidents.manage','logistics_inventory.count','logistics_inventory.read','logistics_inventory.reconcile','logistics_quality.manage','logistics_quality.read','logistics_quality.release','logistics_services.manage','receiving.create','returns.manage','returns.read','returns.receive','returns.resolve','storage.read','suppliers.approve','suppliers.bank.manage','suppliers.bank.read','suppliers.configure','suppliers.documents','suppliers.evaluate','tms.delivery','tms.dispatch','tms.finance','tms.incidents','tms.manage','tms.read','transfers.approve','transfers.cancel');

-- 2. Catálogo agrupado por las pantallas actuales y con descripciones claras.
UPDATE permission_catalog SET module = CASE module
  WHEN 'dashboard' THEN 'Inicio'
  WHEN 'customers' THEN 'Clientes'
  WHEN 'products' THEN 'Productos'
  WHEN 'inventory' THEN 'Inventario'
  WHEN 'logistics' THEN 'Bodega'
  WHEN 'receiving' THEN 'Bodega'
  WHEN 'suppliers' THEN 'Proveedores'
  WHEN 'imports' THEN 'Importaciones'
  WHEN 'pos' THEN 'Punto de venta y cajas'
  WHEN 'sales' THEN 'Ventas'
  WHEN 'finance' THEN 'Finanzas'
  WHEN 'tax' THEN 'Parámetros tributarios'
  WHEN 'users' THEN 'Usuarios y accesos'
  WHEN 'settings' THEN 'Empresa y configuración'
  ELSE module END;

UPDATE permission_catalog p SET description = d.description FROM (VALUES
  ('inventory.read', 'Ver existencias, kardex, valoración, panel de bodega y cuarentena'),
  ('inventory.adjust', 'Ajustes, conteo físico, saldo inicial y decisiones de cuarentena (liberar, devolver, dar de baja)'),
  ('receiving.read', 'Ver recepciones, importaciones por recibir y notas de ingreso'),
  ('receiving.close', 'Recibir importaciones y compras nacionales; anular recepciones abiertas'),
  ('dispatch.read', 'Ver ventas por despachar, pedidos y guías de remisión'),
  ('dispatch.manage', 'Crear y anular pedidos de despacho'),
  ('dispatch.pick', 'Preparar pedidos (recoger y empacar)'),
  ('dispatch.confirm', 'Despachar pedidos con guía de remisión'),
  ('transfers.read', 'Ver transferencias y reposición de locales'),
  ('transfers.request', 'Crear transferencias y reposiciones de locales'),
  ('transfers.ship', 'Despachar transferencias con guía de remisión'),
  ('transfers.receive', 'Recibir transferencias y registrar diferencias'),
  ('storage.write', 'Bodegas y ubicaciones: crear, editar, bloquear y reubicar mercadería'),
  ('imports.read', 'Ver importaciones, su costeo, gastos y seguimiento'),
  ('imports.write', 'Crear y liquidar importaciones, registrar gastos, seguimiento y documentos, cambiar estado y anular'),
  ('suppliers.read', 'Ver proveedores y sus compras'),
  ('suppliers.write', 'Crear, editar, suspender y archivar proveedores'),
  ('pos.void', 'Anular ventas del POS y autorizar devoluciones de clientes'),
  ('pos.discount', 'Autorizar descuentos del POS por encima del límite del cajero'),
  ('users.profile', 'Ver y editar el propio perfil, clave y sesiones'),
  ('users.read', 'Ver el equipo, sus roles y permisos'),
  ('users.manage', 'Crear usuarios, cambiar roles, claves y sucursales, activar y desactivar')
) AS d(permission_key, description)
WHERE p.permission_key = d.permission_key;

-- 3. Todos los roles pueden ver y editar su propio perfil (antes solo cinco roles podían).
INSERT INTO role_permissions (company_id, role, permission_key, allowed)
SELECT r.company_id, r.role_key, 'users.profile', true FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = true;
