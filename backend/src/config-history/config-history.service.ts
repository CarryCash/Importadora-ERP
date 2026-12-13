import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

/**
 * Historial de cambios de configuración (D79). Junta dos fuentes de audit_logs:
 *  - Registros con el antes y el después que escriben las pantallas de configuración (pos.settings,
 *    period.close, pos.card_route…).
 *  - Registros automáticos de cada cambio (POST/PATCH/PUT/DELETE) en las rutas de configuración, que dicen
 *    quién, cuándo y qué ruta, sin los valores. Si el mismo cambio ya tiene registro con valores, el
 *    automático no se muestra.
 */
interface ModuleDef {
  key: string;
  label: string;
  actions: string[];
  paths: string[];
}

export const CONFIG_MODULES: ModuleDef[] = [
  {
    key: 'pos',
    label: 'Caja (POS)',
    actions: ['pos.settings', 'pos.disc_limits', 'pos.shortcuts', 'pos.margin_rule', 'pos.card_route', 'pos.dev_create', 'pos.dev_update', 'pos.dev_remove'],
    paths: ['/api/pos/terminals%', '/api/pos/cashiers/%', '/api/pos/settings', '/api/pos/config/%', '/api/pos/reasons%', '/api/pos/combos%', '/api/pos/coupons%', '/api/pos/devices%'],
  },
  { key: 'pricing', label: 'Listas de precios', actions: [], paths: ['/api/product-pricing/lists%'] },
  { key: 'payments', label: 'Formas de pago y cuentas de dinero', actions: ['paymethod.new', 'paymethod.edit', 'paymethod.del', 'account.new', 'account.edit'], paths: ['/api/payment-methods%', '/api/money-accounts%'] },
  { key: 'company', label: 'Empresa y sucursales', actions: ['company.update', 'branch.create', 'branch.update'], paths: ['/api/company/profile', '/api/company/branches%', '/api/company/settings%', '/api/company/modules%'] },
  { key: 'tax', label: 'Impuestos', actions: ['tax.create', 'tax.update', 'tax.delete', 'tax.ice.create', 'tax.ice.update', 'tax.iva.cancel', 'tax.iva.schedule', 'tax.wh.create', 'tax.wh.update'], paths: ['/api/tax/%', '/api/tax-parameters%'] },
  { key: 'sri', label: 'Facturación electrónica (SRI)', actions: [], paths: ['/api/sri/config', '/api/sri/certificate', '/api/sri/sequences'] },
  {
    key: 'accounting',
    label: 'Contabilidad',
    actions: ['policy.update', 'period.close', 'period.reopen', 'year.close', 'year.revert', 'ledger.assign'],
    paths: ['/api/accounting/accounts%', '/api/accounting/periods/policy', '/api/accounting/money-accounts/%'],
  },
  { key: 'treasury', label: 'Tesorería', actions: ['cashflow.config', 'cashflow.fixed'], paths: ['/api/treasury/cashflow/settings', '/api/treasury/cashflow/recurring%'] },
  { key: 'users', label: 'Usuarios y permisos', actions: [], paths: ['/api/users/:id', '/api/security/departments%', '/api/security/users/%', '/api/security/roles%', '/api/security/permissions%'] },
  { key: 'plugins', label: 'Plugins', actions: [], paths: ['/api/plugins%'] },
  { key: 'privacy', label: 'Protección de datos', actions: ['privacy.settings'], paths: [] },
  { key: 'features', label: 'Tipo de negocio y funciones', actions: ['company.features'], paths: [] },
  { key: 'integrations', label: 'Integraciones (webhooks)', actions: ['webhook.create', 'webhook.update', 'webhook.delete', 'webhook.secret'], paths: [] },
];

const METHODS = ['POST', 'PATCH', 'PUT', 'DELETE'];
const METHOD_LABELS: Record<string, string> = { POST: 'Creó / ejecutó', PATCH: 'Modificó', PUT: 'Reemplazó', DELETE: 'Eliminó' };

/** Campos que cambiaron entre el antes y el después (comparación por valor). */
export function diffChanges(changes: any): Array<{ field: string; before: unknown; after: unknown }> {
  if (!changes || typeof changes !== 'object') return [];
  const hasPair = 'before' in changes || 'after' in changes;
  const before = hasPair && changes.before && typeof changes.before === 'object' ? changes.before : {};
  const after = hasPair ? (changes.after && typeof changes.after === 'object' ? changes.after : {}) : changes;
  if (hasPair && (changes.before === null || typeof changes.before !== 'object') && (changes.after === null || typeof changes.after !== 'object')) {
    return [{ field: 'valor', before: changes.before ?? null, after: changes.after ?? null }];
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys
    .filter((k) => !['updated_at', 'created_at', 'updated_by', 'company_id', 'id'].includes(k))
    .filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null))
    .map((k) => ({ field: k, before: before[k] ?? null, after: after[k] ?? null }));
}

/** Módulo de un registro: por su acción o por su ruta. */
export function moduleOf(row: { action: string; resource: string | null }): string | null {
  for (const m of CONFIG_MODULES) {
    if (m.actions.includes(row.action)) return m.key;
    if (METHODS.includes(row.action) && row.resource && m.paths.some((p) => likeMatch(row.resource!, p))) return m.key;
  }
  return null;
}

const likeMatch = (text: string, pattern: string) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`).test(text);

@Injectable()
export class ConfigHistoryService {
  constructor(private readonly db: DatabaseService) {}

  async list(companyId: string, query: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(query?.from ?? '')) ? String(query.from) : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(query?.to ?? '')) ? String(query.to) : null;
    if (from && to && from > to) throw new BadRequestException('La fecha inicial es posterior a la final.');
    const module = CONFIG_MODULES.some((m) => m.key === query?.module) ? String(query.module) : null;
    const userId = /^[0-9a-f-]{36}$/i.test(String(query?.user_id ?? '')) ? String(query.user_id) : null;
    const defs = module ? CONFIG_MODULES.filter((m) => m.key === module) : CONFIG_MODULES;
    const actions = defs.flatMap((m) => m.actions);
    const paths = defs.flatMap((m) => m.paths);
    const rows = (await this.db.query(
      `SELECT a.id, a.action, a.resource, a.resource_id, a.status_code, a.changes, a.created_at, a.actor_id,
              COALESCE(u.full_name, u.username) actor_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.company_id = $1
         AND (a.action = ANY($2::text[]) OR (a.action = ANY($3::text[]) AND a.resource LIKE ANY($4::text[]) AND COALESCE(a.status_code, 200) < 400))
         AND ($5::date IS NULL OR a.created_at >= ($5::date::timestamp AT TIME ZONE 'America/Guayaquil'))
         AND ($6::date IS NULL OR a.created_at < (($6::date + 1)::timestamp AT TIME ZONE 'America/Guayaquil'))
         AND ($7::uuid IS NULL OR a.actor_id = $7)
       ORDER BY a.created_at DESC LIMIT 1500`,
      [companyId, actions, METHODS, paths, from, to, userId],
    )).rows;
    // El registro automático sobra si el mismo cambio (misma persona, ±5 s) tiene registro con valores.
    const explicit = rows.filter((r: any) => !METHODS.includes(r.action));
    const kept = rows.filter((r: any) => {
      if (!METHODS.includes(r.action)) return true;
      const t = new Date(r.created_at).getTime();
      return !explicit.some((e: any) => e.actor_id === r.actor_id && Math.abs(new Date(e.created_at).getTime() - t) <= 5000);
    });
    const labels = new Map(CONFIG_MODULES.map((m) => [m.key, m.label]));
    const out = kept
      .map((r: any) => {
        const key = moduleOf(r);
        return key
          ? {
              id: r.id,
              created_at: r.created_at,
              actor_name: r.actor_name,
              module: key,
              module_label: labels.get(key),
              action: METHODS.includes(r.action) ? METHOD_LABELS[r.action] : r.action,
              resource: r.resource,
              resource_id: r.resource_id,
              with_values: !METHODS.includes(r.action),
              changes: diffChanges(r.changes),
            }
          : null;
      })
      .filter(Boolean)
      .slice(0, Math.min(Math.max(Number(query?.limit) || 300, 1), 1000));
    const users = (await this.db.query(
      `SELECT DISTINCT u.id, COALESCE(u.full_name, u.username) name FROM company_memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 ORDER BY 2`,
      [companyId],
    )).rows;
    return { rows: out, modules: CONFIG_MODULES.map((m) => ({ key: m.key, label: m.label })), users };
  }
}
