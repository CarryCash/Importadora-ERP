import { BadRequestException, Controller, Get, Injectable, Module, Query, Req } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

/*
 * Buscador central del ERP (D66). Una sola consulta busca en todos los registros que el usuario
 * puede ver en su empresa y devuelve, para cada uno, la dirección que abre ese registro exacto.
 * Las pantallas del menú se buscan en el navegador, a partir del registro de módulos.
 *
 * - Cada sección exige el mismo permiso de lectura que su pantalla.
 * - Sin distinguir mayúsculas ni tildes (translate), con comodines escapados.
 * - Hasta 6 resultados por sección; los que empiezan con lo buscado van primero.
 */

export type SearchHit = { kind: string; id: string; title: string; detail: string | null; href: string };
export type SearchGroup = { kind: string; label: string; items: SearchHit[] };

const LIMIT = 6;
const ADMIN_ROLES = ['admin', 'erp_admin'];
const ACCENTS = ['áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN'];
/** Columna sin tildes y en minúsculas, para comparar con lo buscado ya normalizado. */
const n = (column: string) => `translate(lower(coalesce(${column}::text, '')), '${ACCENTS[0]}', '${ACCENTS[1]}')`;

/** Monto como lo muestra el ERP: $1234,50. */
const money = (column: string) => `'$' || replace(to_char(${column}, 'FM999999990.00'), '.', ',')`;

function normalizeTerm(raw: string) {
  return raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

type Section = {
  kind: string;
  label: string;
  permission: string;
  /** SQL con $1 = empresa, $2 = '%término%', $3 = 'término%'. Debe devolver id, title, detail, href y starts. */
  sql: (match: (...columns: string[]) => string, starts: (column: string) => string) => string;
};

const SECTIONS: Section[] = [
  {
    kind: 'product',
    label: 'Productos',
    permission: 'products.read',
    sql: (m, s) => `
      SELECT p.id, p.name title,
             concat_ws(' · ', nullif(p.sku, ''), nullif(p.brand, ''), CASE WHEN NOT p.is_active THEN 'inactivo' END) detail,
             '/products/' || p.id href, ${s('p.sku')} OR ${s('p.name')} OR ${s('p.barcode')} starts
      FROM products p
      WHERE p.company_id = $1 AND p.archived_at IS NULL
        AND ${m('p.name', 'p.sku', 'p.barcode', 'p.reference', 'p.brand', 'p.commercial_name', 'p.category')}`,
  },
  {
    kind: 'customer',
    label: 'Clientes',
    permission: 'customers.read',
    sql: (m, s) => `
      SELECT c.id, coalesce(nullif(c.business_name, ''), c.name) title,
             concat_ws(' · ', nullif(c.identification_number, ''), nullif(c.code, ''), nullif(c.phone, ''), CASE WHEN NOT c.is_active THEN 'inactivo' END) detail,
             '/customers?open=' || c.id href, ${s('c.identification_number')} OR ${s('c.name')} starts
      FROM customers c
      WHERE c.company_id = $1
        AND ${m('c.name', 'c.business_name', 'c.trade_name', 'c.identification_number', 'c.code', 'c.email', 'c.phone')}`,
  },
  {
    kind: 'supplier',
    label: 'Proveedores',
    permission: 'suppliers.read',
    sql: (m, s) => `
      SELECT su.id, coalesce(nullif(su.trade_name, ''), su.name) title,
             concat_ws(' · ', CASE WHEN su.supplier_type = 'national' THEN 'RUC ' || su.tax_id ELSE su.country END, nullif(su.supplier_code, '')) detail,
             '/suppliers?open=' || su.id href, ${s('su.tax_id')} OR ${s('su.name')} starts
      FROM suppliers su
      WHERE su.company_id = $1
        AND ${m('su.name', 'su.legal_name', 'su.trade_name', 'su.tax_id', 'su.supplier_code', 'su.email', 'su.country')}`,
  },
  {
    kind: 'sale',
    label: 'Ventas y facturas',
    permission: 'pos.reports',
    sql: (m, s) => `
      SELECT s.id, s.sale_number title,
             concat_ws(' · ', to_char(s.created_at, 'DD/MM/YYYY'), coalesce(c.name, 'Consumidor final'), ${money('s.total_amount')},
                       nullif(i.internal_number, ''), CASE WHEN s.status = 'cancelled' THEN 'anulada' END) detail,
             '/cash-registers?tab=sales&sale=' || s.id href, ${s('s.sale_number')} OR ${s('i.internal_number')} starts
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN invoices i ON i.sale_id = s.id
      WHERE s.company_id = $1 AND s.cash_session_id IS NOT NULL
        AND ${m('s.sale_number', 'i.internal_number', 'i.invoice_number', 'c.name', 'c.identification_number')}
      ORDER BY s.created_at DESC`,
  },
  {
    kind: 'return',
    label: 'Devoluciones',
    permission: 'pos.reports',
    sql: (m, s) => `
      SELECT r.id, r.return_number title,
             concat_ws(' · ', to_char(r.created_at, 'DD/MM/YYYY'), 'venta ' || sa.sale_number, ${money('r.refund_amount')}) detail,
             CASE WHEN r.sale_id IS NOT NULL THEN '/cash-registers?tab=sales&sale=' || r.sale_id ELSE '/cash-registers?tab=reports' END href,
             ${s('r.return_number')} starts
      FROM returns r
      LEFT JOIN sales sa ON sa.id = r.sale_id
      WHERE r.company_id = $1 AND r.return_number IS NOT NULL
        AND ${m('r.return_number', 'sa.sale_number', 'r.reason')}
      ORDER BY r.created_at DESC`,
  },
  {
    kind: 'import',
    label: 'Importaciones',
    permission: 'imports.read',
    sql: (m, s) => `
      SELECT im.id, coalesce(nullif(im.bl_number, ''), nullif(im.tracking_number, ''), 'Importación del ' || to_char(im.import_date, 'DD/MM/YYYY')) title,
             concat_ws(' · ', su.name, nullif(im.supplier_invoice_number, ''), im.status) detail,
             '/imports/' || im.id href, ${s('im.bl_number')} OR ${s('im.tracking_number')} starts
      FROM imports im
      LEFT JOIN suppliers su ON su.id = im.supplier_id
      WHERE im.company_id = $1
        AND ${m('im.bl_number', 'im.tracking_number', 'im.supplier_invoice_number', 'im.customs_declaration_number', 'im.courier', 'su.name', 'im.country')}
      ORDER BY im.created_at DESC`,
  },
  {
    kind: 'receipt',
    label: 'Recepciones',
    permission: 'receiving.read',
    sql: (m, s) => `
      SELECT g.id, g.receipt_number title,
             concat_ws(' · ', su.name, nullif(g.supplier_invoice_number, ''), g.status) detail,
             CASE WHEN g.status = 'closed' THEN '/receiving?tab=history&note=' || g.id ELSE '/receiving' END href,
             ${s('g.receipt_number')} OR ${s('g.supplier_invoice_number')} starts
      FROM goods_receipts g
      LEFT JOIN suppliers su ON su.id = g.supplier_id
      WHERE g.company_id = $1
        AND ${m('g.receipt_number', 'g.supplier_invoice_number', 'su.name', 'g.carrier_name', 'g.vehicle_plate')}
      ORDER BY g.created_at DESC`,
  },
  {
    kind: 'transfer',
    label: 'Transferencias',
    permission: 'transfers.read',
    sql: (m, s) => `
      SELECT t.id, t.transfer_number title,
             concat_ws(' · ', wf.name || ' → ' || wt.name, t.status) detail,
             '/transfers?open=' || t.id href, ${s('t.transfer_number')} starts
      FROM inventory_transfers t
      LEFT JOIN warehouses wf ON wf.id = t.from_warehouse_id
      LEFT JOIN warehouses wt ON wt.id = t.to_warehouse_id
      WHERE t.company_id = $1
        AND ${m('t.transfer_number', 'wf.name', 'wt.name', 't.reason')}
      ORDER BY t.created_at DESC`,
  },
  {
    kind: 'dispatch',
    label: 'Despachos',
    permission: 'dispatch.read',
    sql: (m, s) => `
      SELECT f.id, f.fulfillment_number title,
             concat_ws(' · ', sa.sale_number, nullif(f.recipient_name, ''), f.status) detail,
             '/dispatch?tab=' || CASE WHEN f.status IN ('dispatched', 'delivered', 'completed') THEN 'done' ELSE 'orders' END || '&open=' || f.id href,
             ${s('f.fulfillment_number')} starts
      FROM fulfillment_orders f
      LEFT JOIN sales sa ON sa.id = f.sale_id
      WHERE f.company_id = $1
        AND ${m('f.fulfillment_number', 'sa.sale_number', 'f.recipient_name', 'f.shipping_city')}
      ORDER BY f.created_at DESC`,
  },
  {
    kind: 'guide',
    label: 'Guías de remisión',
    permission: 'dispatch.read',
    sql: (m, s) => `
      SELECT rg.id, rg.guide_number title,
             concat_ws(' · ', to_char(rg.created_at, 'DD/MM/YYYY'), nullif(rg.recipient_name, ''), nullif(rg.carrier_name, '')) detail,
             CASE WHEN rg.source_type = 'transfer' THEN '/transfers?guide=' ELSE '/dispatch?guide=' END || rg.id href,
             ${s('rg.guide_number')} starts
      FROM remission_guides rg
      WHERE rg.company_id = $1
        AND ${m('rg.guide_number', 'rg.recipient_name', 'rg.carrier_name', 'rg.vehicle_plate', 'rg.reference')}
      ORDER BY rg.created_at DESC`,
  },
  {
    kind: 'payable',
    label: 'Cuentas por pagar',
    permission: 'finance.read',
    sql: (m, s) => `
      SELECT pa.id, coalesce(nullif(pa.document_number, ''), pa.description) title,
             concat_ws(' · ', pa.supplier_name, ${money('pa.total')}, pa.status) detail,
             '/finance?tab=payables&open=' || pa.id href, ${s('pa.document_number')} starts
      FROM payables pa
      WHERE pa.company_id = $1
        AND ${m('pa.document_number', 'pa.supplier_name', 'pa.description')}
      ORDER BY pa.document_date DESC NULLS LAST`,
  },
  {
    kind: 'expense',
    label: 'Gastos',
    permission: 'finance.read',
    sql: (m, s) => `
      SELECT e.id, e.description title,
             concat_ws(' · ', to_char(e.date, 'DD/MM/YYYY'), nullif(e.supplier_name, ''), nullif(e.invoice_number, ''), ${money('e.amount')}) detail,
             '/finance?tab=expenses&day=' || to_char(e.date, 'YYYY-MM-DD') href, ${s('e.invoice_number')} starts
      FROM expenses e
      WHERE e.company_id = $1 AND e.voided_at IS NULL
        AND ${m('e.description', 'e.supplier_name', 'e.invoice_number', 'e.category')}
      ORDER BY e.date DESC`,
  },
  {
    kind: 'user',
    label: 'Usuarios',
    permission: 'users.read',
    sql: (m, s) => `
      SELECT u.id, coalesce(nullif(u.full_name, ''), u.username) title,
             concat_ws(' · ', u.username, nullif(u.email, ''), CASE WHEN NOT m2.is_active OR NOT u.is_active THEN 'inactivo' END) detail,
             '/users?open=' || u.id href, ${s('u.full_name')} OR ${s('u.username')} starts
      FROM users u
      JOIN company_memberships m2 ON m2.user_id = u.id AND m2.company_id = $1
      WHERE ${m('u.full_name', 'u.username', 'u.email')}`,
  },
  {
    kind: 'warehouse',
    label: 'Bodegas y locales',
    permission: 'inventory.read',
    sql: (m, s) => `
      SELECT w.id, w.name title, concat_ws(' · ', w.code, b.name, CASE WHEN NOT w.is_active THEN 'inactiva' END) detail,
             '/warehouses?open=' || w.id href, ${s('w.name')} OR ${s('w.code')} starts
      FROM warehouses w
      LEFT JOIN branches b ON b.id = w.branch_id
      WHERE w.company_id = $1
        AND ${m('w.name', 'w.code', 'w.address', 'b.name')}`,
  },
  {
    kind: 'terminal',
    label: 'Cajas',
    permission: 'pos.reports',
    sql: (m, s) => `
      SELECT t.id, t.code || ' · ' || t.name title, concat_ws(' · ', b.name, 'punto ' || t.emission_point, CASE WHEN NOT t.is_active THEN 'inactiva' END) detail,
             '/cash-registers?tab=cashiers' href, ${s('t.code')} starts
      FROM pos_terminals t
      JOIN branches b ON b.id = t.branch_id
      WHERE t.company_id = $1
        AND ${m('t.code', 't.name', 'b.name')}`,
  },
];

@Injectable()
export class SearchService {
  constructor(private readonly db: DatabaseService) {}

  private async permissions(companyId: string, userId: string) {
    const roles = (await this.db.query(
      `SELECT role_key FROM company_user_roles WHERE company_id = $1 AND user_id = $2`, [companyId, userId],
    )).rows.map((r: any) => r.role_key as string);
    if (roles.some((r) => ADMIN_ROLES.includes(r))) return null; // administrador: todo
    const rows = (await this.db.query(
      `SELECT DISTINCT rp.permission_key FROM company_user_roles ur
       JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key AND rp.allowed
       WHERE ur.company_id = $1 AND ur.user_id = $2`,
      [companyId, userId],
    )).rows;
    return new Set(rows.map((r: any) => r.permission_key as string));
  }

  async search(companyId: string, userId: string, role: string | undefined, raw: unknown): Promise<{ query: string; groups: SearchGroup[] }> {
    const query = normalizeTerm(String(raw ?? '')).slice(0, 80);
    if (query.length < 2) throw new BadRequestException('Escribe al menos 2 letras o números.');
    const allowed = role === 'admin' ? null : await this.permissions(companyId, userId);
    const escaped = query.replace(/[\\%_]/g, (c) => `\\${c}`);
    const contains = `%${escaped}%`;
    const prefix = `${escaped}%`;
    const match = (...columns: string[]) => `(${columns.map((c) => `${n(c)} LIKE $2`).join(' OR ')})`;
    const starts = (column: string) => `${n(column)} LIKE $3`;
    const visible = SECTIONS.filter((s) => !allowed || allowed.has(s.permission));
    const groups = await Promise.all(
      visible.map(async (section) => {
        const sql = `SELECT id, title, detail, href FROM (${section.sql(match, starts)}) x ORDER BY starts DESC NULLS LAST LIMIT ${LIMIT}`;
        try {
          const rows = (await this.db.query(sql, [companyId, contains, prefix])).rows;
          return {
            kind: section.kind,
            label: section.label,
            items: rows.map((r: any) => ({ kind: section.kind, id: String(r.id), title: String(r.title ?? ''), detail: r.detail || null, href: String(r.href) })),
          };
        } catch (error) {
          // Una sección con problemas no tumba el buscador completo.
          console.error(`[buscador] sección ${section.kind}:`, (error as Error).message);
          return { kind: section.kind, label: section.label, items: [] };
        }
      }),
    );
    return { query, groups: groups.filter((g) => g.items.length) };
  }
}

@Controller('api/search')
export class SearchController {
  constructor(private readonly service: SearchService) {}

  /** Cualquier usuario con sesión; cada sección se filtra por su permiso de lectura. */
  @Get()
  search(@Req() req: any, @Query('q') q: string) {
    return this.service.search(req.user.company_id, req.user.sub, req.user.role, q);
  }
}

@Module({ controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
