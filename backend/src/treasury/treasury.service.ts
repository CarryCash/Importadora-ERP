import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { AccountingService, type EntryLineInput } from '../accounting/accounting.service';

/*
 * Tesorería (D78).
 *   Conciliación bancaria por cuenta de dinero (banco, procesadora, billetera, bóveda):
 *     - importación del estado de cuenta con plantilla por banco (qué columna es qué) y sin duplicados;
 *     - cuadre contra los movimientos del ERP que entran o salen de esa cuenta: cobros, pagos a proveedores,
 *       pagos de ventas del ERP, cierres de caja (tarjeta, transferencia…) y depósitos de efectivo;
 *     - partidas que solo están en el banco (comisiones, intereses, retenciones de la procesadora) con asiento
 *       aprobado por el contador;
 *     - cierre mensual: saldo del banco, saldo contable y partidas pendientes que explican la diferencia.
 *   Flujo de caja proyectado: saldo actual + cobros y pagos por vencer + SRI + gastos fijos + ajustes.
 */

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;
export const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const monthEnd = (period: string) => {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export type ItemType = 'receivable_payment' | 'payable_payment' | 'sale_payment' | 'card_close' | 'cash_deposit';
const ITEM_TYPES: ItemType[] = ['receivable_payment', 'payable_payment', 'sale_payment', 'card_close', 'cash_deposit'];

export interface Mapping {
  header_rows: number;
  date: number;
  description: number | null;
  reference: number | null;
  amount: number | null;
  debit: number | null;
  credit: number | null;
  balance: number | null;
  date_format: 'dmy' | 'mdy' | 'ymd';
  decimal: '.' | ',';
}

/** Fecha de una celda del banco: número de serie de Excel, Date o texto día/mes/año (o el formato elegido). */
export function parseBankDate(v: unknown, fmt: Mapping['date_format']): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86_400_000).toISOString().slice(0, 10);
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = String(v).trim().slice(0, 10);
  const parts = s.split(/[/.\-\s]/).filter(Boolean);
  if (parts.length < 3) return null;
  let y: number, m: number, d: number;
  if (parts[0].length === 4 || fmt === 'ymd') [y, m, d] = parts.map(Number);
  else if (fmt === 'mdy') [m, d, y] = parts.map(Number);
  else [d, m, y] = parts.map(Number);
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100)) return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return new Date(`${iso}T12:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
}

/** Monto de una celda: admite $, espacios, paréntesis o signo negativo y coma o punto decimal. */
export function parseBankAmount(v: unknown, decimal: Mapping['decimal']): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? r2(v) : null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$\sUSD]/gi, '');
  if (s.endsWith('-')) {
    neg = true;
    s = s.slice(0, -1);
  }
  if (s.startsWith('-')) {
    neg = !neg;
    s = s.slice(1);
  }
  s = decimal === ',' ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = r2(Number(s));
  return neg ? -n : n;
}

/** Día de vencimiento mensual del SRI según el noveno dígito del RUC (1 → 10, 2 → 12 … 9 → 26, 0 → 28). */
export function sriDueDay(ruc: string | null | undefined): number | null {
  const d = String(ruc ?? '').replace(/\D/g, '')[8];
  if (d === undefined) return null;
  return d === '0' ? 28 : 8 + 2 * Number(d);
}

/** Próxima fecha de pago al SRI (IVA y retenciones del mes anterior) a partir de hoy. */
export function nextSriDue(ruc: string | null | undefined, today: string): string | null {
  const day = sriDueDay(ruc);
  if (!day) return null;
  const [y, m] = today.split('-').map(Number);
  const thisMonth = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (thisMonth >= today) return thisMonth;
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Fechas en que cae un gasto o ingreso fijo dentro de [from, to]. */
export function occurrences(
  r: { frequency: string; day_of: number; start_date: string; end_date: string | null },
  from: string,
  to: string,
): string[] {
  const out: string[] = [];
  const start = r.start_date > from ? r.start_date : from;
  const end = r.end_date && r.end_date < to ? r.end_date : to;
  if (start > end) return out;
  if (r.frequency === 'weekly' || r.frequency === 'biweekly') {
    const step = r.frequency === 'weekly' ? 7 : 14;
    // Primer día de la semana pedido (1 = lunes … 7 = domingo) desde la fecha de inicio del gasto.
    let d = r.start_date;
    const dow = (x: string) => ((new Date(`${x}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const want = Math.min(7, Math.max(1, r.day_of));
    d = addDays(d, (want - dow(d) + 7) % 7);
    while (d < start) d = addDays(d, step);
    for (; d <= end; d = addDays(d, step)) out.push(d);
    return out;
  }
  const [sy, sm] = r.start_date.split('-').map(Number);
  for (let i = 0; i < 400; i++) {
    const months = r.frequency === 'yearly' ? i * 12 : i;
    const y = sy + Math.floor((sm - 1 + months) / 12);
    const m = ((sm - 1 + months) % 12) + 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const d = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(r.day_of, last)).padStart(2, '0')}`;
    if (d > end) break;
    if (d >= start) out.push(d);
  }
  return out;
}

@Injectable()
export class TreasuryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly accounting: AccountingService,
  ) {}

  private async tx<T>(fn: (client: any) => Promise<T>): Promise<T> {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  private async audit(companyId: string, userId: string, action: string, id: string | null, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'treasury', $4, 200, $5::jsonb)`,
      [companyId, userId, action.slice(0, 16), id, JSON.stringify(changes ?? {})],
    );
  }

  private async moneyAccount(db: Db, companyId: string, id: string) {
    if (!UUID.test(String(id ?? ''))) throw new BadRequestException('Elige el banco o la procesadora.');
    const ma = (await db.query(`SELECT id, name, kind, ledger_account_id FROM money_accounts WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
    if (!ma) throw new NotFoundException('Cuenta de dinero no encontrada.');
    return ma;
  }

  /** Cuenta contable de la cuenta de dinero: la asignada o, por defecto, Bancos (Caja para una bóveda). */
  private async ledgerOf(client: Db, companyId: string, ma: { kind: string; ledger_account_id: string | null }) {
    if (ma.ledger_account_id) return { id: String(ma.ledger_account_id), shared: false };
    const map = await this.accounting.ensureChart(client, companyId);
    const id = map.get(ma.kind === 'vault' ? 'cash' : 'bank');
    if (!id) throw new BadRequestException('Falta la cuenta de Bancos en el plan de cuentas.');
    return { id, shared: true };
  }

  /** ¿La fecha cae en una conciliación cerrada de esa cuenta? */
  private async assertOpen(db: Db, moneyAccountId: string, date: string) {
    const r = await db.query(`SELECT period FROM bank_reconciliations WHERE money_account_id = $1 AND period = $2 AND status = 'closed'`, [moneyAccountId, date.slice(0, 7)]);
    if (r.rowCount) throw new ConflictException(`La conciliación de ${date.slice(0, 7)} de esta cuenta está cerrada: reábrela para hacer cambios.`);
  }

  // ═══ Cuentas de dinero y resumen ═══════════════════════════════════════════

  async accounts(companyId: string) {
    const rows = (
      await this.db.query(
        `SELECT ma.id, ma.name, ma.kind, ma.bank_name, ma.account_number, ma.is_active, ma.ledger_account_id, a.code ledger_code, a.name ledger_name,
                (SELECT COUNT(*)::int FROM bank_statement_lines l WHERE l.money_account_id = ma.id AND l.status = 'pending') pending_lines,
                (SELECT MAX(line_date)::text FROM bank_statement_lines l WHERE l.money_account_id = ma.id) last_line_date,
                (SELECT MAX(period) FROM bank_reconciliations r WHERE r.money_account_id = ma.id AND r.status = 'closed') last_reconciled,
                t.mapping
         FROM money_accounts ma
         LEFT JOIN accounting_accounts a ON a.id = ma.ledger_account_id
         LEFT JOIN bank_statement_templates t ON t.money_account_id = ma.id
         WHERE ma.company_id = $1 ORDER BY ma.is_active DESC, ma.name`,
        [companyId],
      )
    ).rows;
    return rows;
  }

  // ═══ Importación del estado de cuenta ═══════════════════════════════════════

  private mapping(raw: any): Mapping {
    const col = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 60 ? Number(v) : NaN);
    const m: Mapping = {
      header_rows: Math.min(50, Math.max(0, Number(raw?.header_rows) || 0)),
      date: col(raw?.date) as number,
      description: col(raw?.description),
      reference: col(raw?.reference),
      amount: col(raw?.amount),
      debit: col(raw?.debit),
      credit: col(raw?.credit),
      balance: col(raw?.balance),
      date_format: ['dmy', 'mdy', 'ymd'].includes(raw?.date_format) ? raw.date_format : 'dmy',
      decimal: raw?.decimal === ',' ? ',' : '.',
    };
    if ([m.date, m.description, m.reference, m.amount, m.debit, m.credit, m.balance].some((v) => Number.isNaN(v))) {
      throw new BadRequestException('Alguna columna de la plantilla no es válida.');
    }
    if (m.date === null) throw new BadRequestException('Indica la columna de la fecha.');
    if (m.amount === null && m.debit === null && m.credit === null) throw new BadRequestException('Indica la columna del monto, o las de débito y crédito.');
    return m;
  }

  /** Convierte las filas del archivo según la plantilla (sin guardar). */
  parseRows(rows: unknown[][], m: Mapping) {
    const lines: Array<{ line_date: string; description: string | null; reference: string | null; amount: number; balance: number | null; row: number }> = [];
    const errors: Array<{ row: number; reason: string }> = [];
    rows.slice(m.header_rows).forEach((row, i) => {
      const n = i + m.header_rows + 1;
      if (!Array.isArray(row) || row.every((c) => c === null || c === undefined || String(c).trim() === '')) return;
      const date = parseBankDate(row[m.date], m.date_format);
      let amount: number | null = null;
      if (m.amount !== null) amount = parseBankAmount(row[m.amount], m.decimal);
      else {
        const deb = m.debit !== null ? parseBankAmount(row[m.debit], m.decimal) : null;
        const cre = m.credit !== null ? parseBankAmount(row[m.credit], m.decimal) : null;
        if (deb || cre) amount = r2(Math.abs(cre ?? 0) - Math.abs(deb ?? 0));
      }
      if (!date) return errors.push({ row: n, reason: 'Fecha no reconocida' });
      if (!amount) return errors.push({ row: n, reason: 'Sin monto' });
      const txt = (c: number | null, max: number) => (c === null ? null : String(row[c] ?? '').trim().slice(0, max) || null);
      lines.push({ line_date: date, description: txt(m.description, 300), reference: txt(m.reference, 100), amount, balance: m.balance !== null ? parseBankAmount(row[m.balance], m.decimal) : null, row: n });
    });
    return { lines, errors };
  }

  async previewImport(companyId: string, body: any) {
    await this.moneyAccount(this.db as Db, companyId, body?.money_account_id);
    const rows = Array.isArray(body?.rows) ? (body.rows as unknown[][]).slice(0, 20000) : [];
    const parsed = this.parseRows(rows, this.mapping(body?.mapping));
    return { lines: parsed.lines.slice(0, 50), total: parsed.lines.length, errors: parsed.errors.slice(0, 50), error_count: parsed.errors.length, sum: r2(parsed.lines.reduce((s, l) => s + l.amount, 0)) };
  }

  async importStatement(companyId: string, userId: string, body: any) {
    const rows = Array.isArray(body?.rows) ? (body.rows as unknown[][]) : [];
    if (!rows.length) throw new BadRequestException('El archivo no tiene filas.');
    if (rows.length > 20000) throw new BadRequestException('El archivo tiene más de 20 000 filas: divídelo por mes.');
    const m = this.mapping(body?.mapping);
    const parsed = this.parseRows(rows, m);
    if (!parsed.lines.length) throw new BadRequestException('No se reconoció ningún movimiento con esa plantilla. Revisa las columnas y el formato de fecha.');
    const out = await this.tx(async (client) => {
      const ma = await this.moneyAccount(client, companyId, body?.money_account_id);
      const closed = (await client.query(`SELECT period FROM bank_reconciliations WHERE money_account_id = $1 AND status = 'closed'`, [ma.id])).rows.map((r: any) => r.period);
      await client.query(
        `INSERT INTO bank_statement_templates (money_account_id, company_id, mapping, updated_at) VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (money_account_id) DO UPDATE SET mapping = EXCLUDED.mapping, updated_at = now()`,
        [ma.id, companyId, JSON.stringify(m)],
      );
      const imp = (
        await client.query(`INSERT INTO bank_statement_imports (company_id, money_account_id, file_name, rows_read, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [
          companyId,
          ma.id,
          String(body?.file_name ?? '').slice(0, 200) || null,
          parsed.lines.length,
          userId,
        ])
      ).rows[0].id;
      // Dos movimientos idénticos el mismo día son válidos: se distinguen por su orden de aparición.
      const seen = new Map<string, number>();
      let added = 0;
      let dup = 0;
      let inClosed = 0;
      for (const l of parsed.lines) {
        if (closed.includes(l.line_date.slice(0, 7))) {
          inClosed++;
          continue;
        }
        const key = [l.line_date, l.amount.toFixed(2), l.reference ?? '', (l.description ?? '').toLowerCase(), l.balance?.toFixed(2) ?? ''].join('|');
        const occ = (seen.get(key) ?? 0) + 1;
        seen.set(key, occ);
        const hash = createHash('sha256').update(`${key}|${occ}`).digest('hex');
        const r = await client.query(
          // created_at con clock_timestamp(): cada línea queda en el orden del archivo (con now() todas tenían la misma
          // hora y el «saldo final» del banco de un día con varias líneas salía al azar).
          `INSERT INTO bank_statement_lines (company_id, money_account_id, import_id, line_date, description, reference, amount, balance, line_hash, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp()) ON CONFLICT (money_account_id, line_hash) DO NOTHING RETURNING id`,
          [companyId, ma.id, imp, l.line_date, l.description, l.reference, l.amount, l.balance, hash, userId],
        );
        if (r.rowCount) added++;
        else dup++;
      }
      await client.query(`UPDATE bank_statement_imports SET rows_added = $2, rows_duplicated = $3 WHERE id = $1`, [imp, added, dup]);
      return { import_id: imp, money_account_id: ma.id, added, duplicated: dup, in_closed_period: inClosed, errors: parsed.errors.slice(0, 50), error_count: parsed.errors.length };
    });
    const auto = await this.autoMatch(companyId, userId, out.money_account_id);
    await this.audit(companyId, userId, 'statement.import', out.import_id, { added: out.added, duplicated: out.duplicated });
    return { ...out, auto_matched: auto.matched };
  }

  async addManualLine(companyId: string, userId: string, body: any) {
    const date = String(body?.line_date ?? '');
    if (!DATE.test(date)) throw new BadRequestException('Fecha no válida.');
    const amount = r2(num(String(body?.amount ?? '').replace(',', '.')));
    if (!amount) throw new BadRequestException('Escribe el monto (negativo si salió del banco).');
    return this.tx(async (client) => {
      const ma = await this.moneyAccount(client, companyId, body?.money_account_id);
      await this.assertOpen(client, ma.id, date);
      const row = (
        await client.query(
          `INSERT INTO bank_statement_lines (company_id, money_account_id, line_date, description, reference, amount, line_hash, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [companyId, ma.id, date, String(body?.description ?? '').slice(0, 300) || 'Movimiento manual', String(body?.reference ?? '').slice(0, 100) || null, amount, `manual-${randomUUID()}`, userId],
        )
      ).rows[0];
      return row;
    });
  }

  async deleteLine(companyId: string, userId: string, id: string) {
    await this.tx(async (client) => {
      const l = await this.line(client, companyId, id, true);
      if (l.status !== 'pending') throw new ConflictException('Deshaz primero el cuadre de esta línea.');
      await this.assertOpen(client, l.money_account_id, l.line_date);
      await client.query(`DELETE FROM bank_statement_lines WHERE id = $1`, [id]);
    });
    await this.audit(companyId, userId, 'statement.delete', id, {});
    return { success: true };
  }

  // ═══ Movimientos del ERP de una cuenta de dinero ═══════════════════════════

  /** Todo lo que el ERP registró entrando o saliendo de la cuenta de dinero (con signo), con su cuadre. */
  async bookItems(db: Db, companyId: string, moneyAccountId: string, opts: { from?: string; to?: string; unmatchedOnly?: boolean; ids?: Array<{ type: string; id: string }> } = {}) {
    const params: unknown[] = [companyId, moneyAccountId];
    const where: string[] = [];
    if (opts.from) {
      params.push(opts.from);
      where.push(`x.item_date >= $${params.length}::date`);
    }
    if (opts.to) {
      params.push(opts.to);
      where.push(`x.item_date <= $${params.length}::date`);
    }
    if (opts.unmatchedOnly) where.push('m.id IS NULL');
    if (opts.ids) {
      params.push(opts.ids.map((i) => `${i.type}:${i.id}`));
      where.push(`(x.item_type || ':' || x.item_id) = ANY($${params.length}::text[])`);
    }
    const rows = (
      await db.query(
        `WITH x AS (
           SELECT 'receivable_payment' item_type, rp.id item_id, rp.payment_date item_date, rp.amount::numeric amount,
                  'Cobro ' || rp.payment_number || COALESCE(' · ' || COALESCE(NULLIF(c.business_name, ''), c.name), '') label, rp.reference, NULL::numeric commission
           FROM receivable_payments rp JOIN payment_methods pm ON pm.id = rp.payment_method_id
           JOIN receivables r ON r.id = rp.receivable_id LEFT JOIN customers c ON c.id = r.customer_id
           WHERE rp.company_id = $1 AND pm.account_id = $2 AND rp.voided_at IS NULL AND rp.method NOT IN ('withholding', 'credit_note', 'return')
           UNION ALL
           SELECT 'payable_payment', pp.id, pp.payment_date, -pp.amount::numeric,
                  'Pago a ' || COALESCE(p.supplier_name, 'proveedor') || COALESCE(' · ' || p.document_number, ''), pp.reference, NULL
           FROM payable_payments pp JOIN payment_methods pm ON pm.id = pp.payment_method_id JOIN payables p ON p.id = pp.payable_id
           WHERE pp.company_id = $1 AND pm.account_id = $2 AND pp.voided_at IS NULL AND pp.withholding_id IS NULL
           UNION ALL
           SELECT 'sale_payment', sp.id, s.sale_date::date, sp.amount::numeric, 'Venta ' || s.sale_number || ' · ' || pm.name, sp.reference, NULL
           FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id JOIN payment_methods pm ON pm.id = sp.payment_method_id
           WHERE s.company_id = $1 AND pm.account_id = $2 AND s.cash_session_id IS NULL AND s.status <> 'cancelled' AND sp.method NOT IN ('cash', 'credit', 'credit_note')
           UNION ALL
           SELECT 'card_close', csm.id, (cs.closed_at AT TIME ZONE 'America/Guayaquil')::date, csm.expected::numeric,
                  'Cierre de caja · ' || csm.method_name || ' · ' || COALESCE(b.name, ''), NULL, csm.commission::numeric
           FROM cash_session_methods csm JOIN cash_sessions cs ON cs.id = csm.session_id LEFT JOIN branches b ON b.id = cs.branch_id
           WHERE csm.company_id = $1 AND csm.account_id = $2 AND cs.status = 'closed' AND csm.kind <> 'cash' AND csm.expected > 0
           UNION ALL
           SELECT 'cash_deposit', d.id, d.deposit_date, d.amount::numeric, 'Depósito de efectivo' || COALESCE(' · ' || b.name, ''), d.reference, NULL
           FROM cash_deposits d LEFT JOIN branches b ON b.id = d.branch_id
           WHERE d.company_id = $1 AND d.money_account_id = $2 AND d.voided_at IS NULL
         )
         SELECT x.item_type, x.item_id, x.item_date::text item_date, x.amount::float amount, x.label, x.reference, x.commission::float commission,
                m.line_id matched_line_id
         FROM x LEFT JOIN bank_line_matches m ON m.item_type = x.item_type AND m.item_id = x.item_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY x.item_date, x.label`,
        params,
      )
    ).rows;
    return rows.map((r: any) => ({ ...r, amount: r2(r.amount), commission: r.commission === null ? null : r2(r.commission) }));
  }

  private async line(db: Db, companyId: string, id: string, lock = false) {
    if (!UUID.test(String(id ?? ''))) throw new BadRequestException('Línea no válida.');
    const l = (
      await db.query(
        `SELECT id, money_account_id, line_date::text line_date, description, reference, amount::float amount, status, journal_entry_id
         FROM bank_statement_lines WHERE id = $1 AND company_id = $2${lock ? ' FOR UPDATE' : ''}`,
        [id, companyId],
      )
    ).rows[0];
    if (!l) throw new NotFoundException('Línea del estado de cuenta no encontrada.');
    return l;
  }

  /** Líneas del banco y movimientos del ERP de un mes, para la pantalla de cuadre. */
  async workspace(companyId: string, q: any) {
    const ma = await this.moneyAccount(this.db as Db, companyId, q?.money_account_id);
    const period = PERIOD.test(String(q?.period ?? '')) ? String(q.period) : todayEc().slice(0, 7);
    const from = `${period}-01`;
    const to = monthEnd(period);
    const [lines, items, rec] = await Promise.all([
      this.db.query(
        `SELECT l.id, l.line_date::text line_date, l.description, l.reference, l.amount::float amount, l.balance::float balance, l.status, l.note,
                e.entry_number,
                COALESCE((SELECT json_agg(json_build_object('type', m.item_type, 'id', m.item_id, 'amount', m.amount::float)) FROM bank_line_matches m WHERE m.line_id = l.id), '[]') matches
         FROM bank_statement_lines l LEFT JOIN journal_entries e ON e.id = l.journal_entry_id
         WHERE l.company_id = $1 AND l.money_account_id = $2 AND l.line_date BETWEEN $3::date AND $4::date
         ORDER BY l.line_date, l.created_at`,
        [companyId, ma.id, from, to],
      ),
      // Movimientos del ERP sin cuadrar hasta fin de mes (los de meses anteriores también: suelen llegar tarde al banco).
      this.bookItems(this.db as Db, companyId, ma.id, { to: addDays(to, 7), unmatchedOnly: true }),
      this.db.query(`SELECT id, status, closed_at FROM bank_reconciliations WHERE money_account_id = $1 AND period = $2 AND status = 'closed'`, [ma.id, period]),
    ]);
    return { account: ma, period, closed: Boolean(rec.rowCount), lines: lines.rows, unmatched_items: items };
  }

  /** Candidatos del ERP para una línea: mismo sentido, monto parecido y fecha cercana primero. */
  async candidates(companyId: string, lineId: string) {
    const l = await this.line(this.db as Db, companyId, lineId);
    const items = (await this.bookItems(this.db as Db, companyId, l.money_account_id, { from: addDays(l.line_date, -45), to: addDays(l.line_date, 7), unmatchedOnly: true })).filter(
      (i) => Math.sign(i.amount) === Math.sign(l.amount),
    );
    const days = (d: string) => Math.abs(Date.parse(d) - Date.parse(l.line_date)) / 86_400_000;
    return items
      .map((i) => ({ ...i, score: Math.abs(i.amount - l.amount) / Math.max(1, Math.abs(l.amount)) * 100 + days(i.item_date) + (l.reference && i.reference && l.reference.includes(i.reference) ? -50 : 0) }))
      .sort((a, b) => a.score - b.score)
      .slice(0, 60);
  }

  // ═══ Cuadre ════════════════════════════════════════════════════════════════

  /** Cuadra solo lo seguro: una línea con un único movimiento del mismo monto a ±3 días (o con la misma referencia). */
  async autoMatch(companyId: string, userId: string, moneyAccountId: string) {
    return this.tx(async (client) => {
      const ma = await this.moneyAccount(client, companyId, moneyAccountId);
      const lines = (
        await client.query(
          `SELECT l.id, l.line_date::text line_date, l.amount::float amount, l.reference FROM bank_statement_lines l
           WHERE l.money_account_id = $1 AND l.status = 'pending'
             AND NOT EXISTS (SELECT 1 FROM bank_reconciliations r WHERE r.money_account_id = l.money_account_id AND r.period = to_char(l.line_date, 'YYYY-MM') AND r.status = 'closed')
           ORDER BY l.line_date`,
          [ma.id],
        )
      ).rows;
      if (!lines.length) return { matched: 0 };
      const items = await this.bookItems(client, companyId, ma.id, { unmatchedOnly: true });
      const used = new Set<string>();
      let matched = 0;
      for (const l of lines) {
        const near = items.filter(
          (i) => !used.has(`${i.item_type}:${i.item_id}`) && Math.abs(i.amount - l.amount) < 0.005 && Math.abs(Date.parse(i.item_date) - Date.parse(l.line_date)) <= 3 * 86_400_000,
        );
        const byRef = l.reference ? near.filter((i) => i.reference && (String(l.reference).includes(i.reference) || i.reference.includes(String(l.reference)))) : [];
        const pick = byRef.length === 1 ? byRef[0] : near.length === 1 ? near[0] : null;
        if (!pick) continue;
        used.add(`${pick.item_type}:${pick.item_id}`);
        await client.query(`INSERT INTO bank_line_matches (company_id, line_id, item_type, item_id, amount) VALUES ($1, $2, $3, $4, $5)`, [companyId, l.id, pick.item_type, pick.item_id, pick.amount]);
        await client.query(`UPDATE bank_statement_lines SET status = 'matched', resolved_by = $2, resolved_at = now(), note = 'Cuadre automático' WHERE id = $1`, [l.id, userId]);
        matched++;
      }
      return { matched };
    });
  }

  /** Asiento por la diferencia o por una partida que solo está en el banco. a > 0: entra al banco. */
  private bankLines(ledger: string, parts: Array<{ account_id: string; amount: number; description: string; cost_center_id?: string | null }>): EntryLineInput[] {
    const out: EntryLineInput[] = [];
    for (const p of parts) {
      const a = r2(p.amount);
      if (Math.abs(a) < 0.005) continue;
      if (a > 0) {
        out.push({ accountId: ledger, description: p.description, debit: a, credit: 0 });
        out.push({ accountId: p.account_id, description: p.description, debit: 0, credit: a, costCenterId: p.cost_center_id ?? null });
      } else {
        out.push({ accountId: p.account_id, description: p.description, debit: -a, credit: 0, costCenterId: p.cost_center_id ?? null });
        out.push({ accountId: ledger, description: p.description, debit: 0, credit: -a });
      }
    }
    return out;
  }

  private async checkAccounts(client: Db, companyId: string, ids: string[]) {
    const uniq = [...new Set(ids)];
    if (uniq.some((i) => !UUID.test(i))) throw new BadRequestException('Cuenta contable no válida.');
    const ok = await client.query(`SELECT id FROM accounting_accounts WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_active AND NOT is_group`, [companyId, uniq]);
    if (ok.rowCount !== uniq.length) throw new BadRequestException('Alguna cuenta no es de la empresa, está inactiva o es de agrupación.');
  }

  /**
   * Cuadre manual: la línea se explica con uno o varios movimientos del ERP más ajustes (comisión, retención de la
   * procesadora, intereses). Debe cumplirse: monto de la línea = Σ movimientos + Σ ajustes.
   */
  async matchLine(companyId: string, userId: string, lineId: string, body: any) {
    const rawItems: any[] = Array.isArray(body?.items) ? body.items : [];
    const adjustments: any[] = Array.isArray(body?.adjustments) ? body.adjustments : [];
    if (!rawItems.length) throw new BadRequestException('Elige al menos un movimiento del ERP.');
    const ids = rawItems.map((i) => ({ type: String(i?.type), id: String(i?.id) }));
    if (ids.some((i) => !ITEM_TYPES.includes(i.type as ItemType) || !UUID.test(i.id))) throw new BadRequestException('Movimiento no válido.');
    const res = await this.tx(async (client) => {
      const l = await this.line(client, companyId, lineId, true);
      if (l.status !== 'pending') throw new ConflictException('La línea ya está cuadrada.');
      await this.assertOpen(client, l.money_account_id, l.line_date);
      const items = await this.bookItems(client, companyId, l.money_account_id, { ids });
      if (items.length !== ids.length) throw new BadRequestException('Algún movimiento no es de esta cuenta.');
      if (items.some((i) => i.matched_line_id)) throw new ConflictException('Algún movimiento ya está cuadrado con otra línea.');
      const adj = adjustments
        .map((a) => ({ account_id: String(a?.account_id ?? ''), amount: r2(num(a?.amount)), description: String(a?.description ?? '').slice(0, 200) || 'Ajuste de conciliación', cost_center_id: a?.cost_center_id && UUID.test(String(a.cost_center_id)) ? String(a.cost_center_id) : null }))
        .filter((a) => Math.abs(a.amount) >= 0.005);
      const total = r2(items.reduce((s, i) => s + i.amount, 0) + adj.reduce((s, a) => s + a.amount, 0));
      if (Math.abs(total - l.amount) > 0.01) {
        throw new BadRequestException(`No cuadra: la línea es $${l.amount.toFixed(2)} y los movimientos más ajustes suman $${total.toFixed(2)}. Agrega la diferencia como ajuste (comisión, retención…).`);
      }
      let entryId: string | null = null;
      if (adj.length) {
        await this.checkAccounts(client, companyId, adj.map((a) => a.account_id));
        const ma = await this.moneyAccount(client, companyId, l.money_account_id);
        const ledger = await this.ledgerOf(client, companyId, ma);
        entryId = await this.accounting.postEntry(client, {
          companyId,
          entryDate: l.line_date,
          sourceType: 'bank_line',
          sourceId: randomUUID(),
          description: `Conciliación ${ma.name}: ${l.description ?? ''}`.slice(0, 400),
          userId,
          lines: this.bankLines(ledger.id, adj),
        });
      }
      for (const i of items) {
        await client.query(`INSERT INTO bank_line_matches (company_id, line_id, item_type, item_id, amount) VALUES ($1, $2, $3, $4, $5)`, [companyId, l.id, i.item_type, i.item_id, i.amount]);
      }
      await client.query(`UPDATE bank_statement_lines SET status = 'matched', journal_entry_id = $2, resolved_by = $3, resolved_at = now(), note = $4 WHERE id = $1`, [
        l.id,
        entryId,
        userId,
        String(body?.note ?? '').slice(0, 300) || null,
      ]);
      return { entry_id: entryId };
    });
    await this.audit(companyId, userId, 'statement.match', lineId, { items: ids.length, adjustments: adjustments.length });
    return res;
  }

  /** Partida que solo está en el banco (comisión, interés, débito bancario): asiento contra la cuenta elegida. */
  async postLine(companyId: string, userId: string, lineId: string, body: any) {
    const accountId = String(body?.account_id ?? '');
    const res = await this.tx(async (client) => {
      const l = await this.line(client, companyId, lineId, true);
      if (l.status !== 'pending') throw new ConflictException('La línea ya está resuelta.');
      await this.assertOpen(client, l.money_account_id, l.line_date);
      await this.checkAccounts(client, companyId, [accountId]);
      const ma = await this.moneyAccount(client, companyId, l.money_account_id);
      const ledger = await this.ledgerOf(client, companyId, ma);
      if (ledger.id === accountId) throw new BadRequestException('Elige la cuenta de contrapartida (gasto bancario, interés, etc.), no la del propio banco.');
      const description = String(body?.description ?? '').trim().slice(0, 200) || l.description || 'Movimiento bancario';
      const entryId = await this.accounting.postEntry(client, {
        companyId,
        entryDate: l.line_date,
        sourceType: 'bank_line',
        sourceId: randomUUID(),
        description: `${ma.name}: ${description}`.slice(0, 400),
        userId,
        lines: this.bankLines(ledger.id, [{ account_id: accountId, amount: l.amount, description, cost_center_id: body?.cost_center_id && UUID.test(String(body.cost_center_id)) ? String(body.cost_center_id) : null }]),
      });
      await client.query(`UPDATE bank_statement_lines SET status = 'posted', journal_entry_id = $2, resolved_by = $3, resolved_at = now(), note = $4 WHERE id = $1`, [l.id, entryId, userId, description]);
      return { entry_id: entryId };
    });
    await this.audit(companyId, userId, 'statement.post', lineId, { account_id: accountId });
    return res;
  }

  async ignoreLine(companyId: string, userId: string, lineId: string, body: any) {
    const note = String(body?.note ?? '').trim().slice(0, 300);
    if (note.length < 5) throw new BadRequestException('Explica por qué esta línea no se cuadra (ej.: ya registrada en otra cuenta).');
    await this.tx(async (client) => {
      const l = await this.line(client, companyId, lineId, true);
      if (l.status !== 'pending') throw new ConflictException('La línea ya está resuelta.');
      await this.assertOpen(client, l.money_account_id, l.line_date);
      await client.query(`UPDATE bank_statement_lines SET status = 'ignored', resolved_by = $2, resolved_at = now(), note = $3 WHERE id = $1`, [l.id, userId, note]);
    });
    await this.audit(companyId, userId, 'statement.ignore', lineId, { note });
    return { success: true };
  }

  /** Deshace el cuadre de una línea (y reversa su asiento si tenía). */
  async undoLine(companyId: string, userId: string, lineId: string) {
    await this.tx(async (client) => {
      const l = await this.line(client, companyId, lineId, true);
      if (l.status === 'pending') throw new ConflictException('La línea no está cuadrada.');
      await this.assertOpen(client, l.money_account_id, l.line_date);
      if (l.journal_entry_id) {
        const e = (await client.query(`SELECT source_id FROM journal_entries WHERE id = $1`, [l.journal_entry_id])).rows[0];
        if (e?.source_id) await this.accounting.reverseSource(client, companyId, 'bank_line', e.source_id, userId, 'Se deshizo el cuadre bancario');
      }
      await client.query(`DELETE FROM bank_line_matches WHERE line_id = $1`, [l.id]);
      await client.query(`UPDATE bank_statement_lines SET status = 'pending', journal_entry_id = NULL, resolved_by = NULL, resolved_at = NULL, note = NULL WHERE id = $1`, [l.id]);
    });
    await this.audit(companyId, userId, 'statement.undo', lineId, {});
    return { success: true };
  }

  // ═══ Depósitos de efectivo ═════════════════════════════════════════════════

  async deposits(companyId: string, q: any) {
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${todayEc().slice(0, 8)}01`;
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : todayEc();
    return (
      await this.db.query(
        `SELECT d.id, d.deposit_date::text deposit_date, d.amount::float amount, d.reference, d.notes, d.voided_at, d.void_reason,
                ma.name account_name, b.name branch_name, u.full_name created_by_name,
                EXISTS (SELECT 1 FROM bank_line_matches m WHERE m.item_type = 'cash_deposit' AND m.item_id = d.id) reconciled
         FROM cash_deposits d JOIN money_accounts ma ON ma.id = d.money_account_id LEFT JOIN branches b ON b.id = d.branch_id LEFT JOIN users u ON u.id = d.created_by
         WHERE d.company_id = $1 AND d.deposit_date BETWEEN $2::date AND $3::date ORDER BY d.deposit_date DESC, d.created_at DESC`,
        [companyId, from, to],
      )
    ).rows;
  }

  /** Depósito del efectivo de caja al banco: sale de Caja y entra a la cuenta contable del banco. */
  async createDeposit(companyId: string, userId: string, body: any) {
    const date = DATE.test(String(body?.deposit_date ?? '')) ? String(body.deposit_date) : todayEc();
    if (date > todayEc()) throw new BadRequestException('El depósito no puede tener fecha futura.');
    const amount = r2(num(String(body?.amount ?? '').replace(',', '.')));
    if (!(amount > 0)) throw new BadRequestException('Escribe el monto depositado.');
    const reference = String(body?.reference ?? '').trim().slice(0, 100);
    if (!reference) throw new BadRequestException('Escribe el número de la papeleta de depósito.');
    const branchId = body?.branch_id && UUID.test(String(body.branch_id)) ? String(body.branch_id) : null;
    const out = await this.tx(async (client) => {
      const ma = await this.moneyAccount(client, companyId, body?.money_account_id);
      if (ma.kind === 'vault') throw new BadRequestException('Elige un banco: la bóveda no recibe depósitos.');
      if (branchId && !(await client.query(`SELECT 1 FROM branches WHERE id = $1 AND company_id = $2`, [branchId, companyId])).rowCount) throw new BadRequestException('Sucursal no válida.');
      const d = (
        await client.query(
          `INSERT INTO cash_deposits (company_id, branch_id, money_account_id, deposit_date, amount, reference, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [companyId, branchId, ma.id, date, amount, reference, String(body?.notes ?? '').slice(0, 300) || null, userId],
        )
      ).rows[0];
      const map = await this.accounting.ensureChart(client, companyId);
      const cash = map.get('cash');
      const ledger = await this.ledgerOf(client, companyId, ma);
      if (cash) {
        await this.accounting.postEntry(client, {
          companyId,
          branchId,
          entryDate: date,
          sourceType: 'cash_deposit',
          sourceId: d.id,
          description: `Depósito de efectivo en ${ma.name} (papeleta ${reference})`,
          userId,
          lines: [
            { accountId: ledger.id, description: `Depósito ${reference}`, debit: amount, credit: 0 },
            { accountId: cash, description: `Sale de caja · depósito ${reference}`, debit: 0, credit: amount },
          ],
        });
      }
      return d;
    });
    await this.audit(companyId, userId, 'deposit.create', out.id, { amount });
    return out;
  }

  async voidDeposit(companyId: string, userId: string, id: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Indica el motivo de la anulación.');
    await this.tx(async (client) => {
      const d = (await client.query(`SELECT id, money_account_id, deposit_date::text deposit_date, voided_at FROM cash_deposits WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!d) throw new NotFoundException('Depósito no encontrado.');
      if (d.voided_at) throw new ConflictException('El depósito ya está anulado.');
      if ((await client.query(`SELECT 1 FROM bank_line_matches WHERE item_type = 'cash_deposit' AND item_id = $1`, [id])).rowCount) {
        throw new ConflictException('El depósito ya está cuadrado con el banco: deshaz primero ese cuadre.');
      }
      await client.query(`UPDATE cash_deposits SET voided_at = now(), void_reason = $2 WHERE id = $1`, [id, reason]);
      await this.accounting.reverseSource(client, companyId, 'cash_deposit', id, userId, reason);
    });
    await this.audit(companyId, userId, 'deposit.void', id, { reason });
    return { success: true };
  }

  // ═══ Conciliación del mes ══════════════════════════════════════════════════

  private async ledgerBalance(db: Db, companyId: string, accountId: string, to: string) {
    return r2(
      num(
        (
          await db.query(
            `SELECT COALESCE(SUM(l.debit - l.credit), 0)::float b FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
             WHERE l.company_id = $1 AND l.account_id = $2 AND e.entry_date <= $3::date`,
            [companyId, accountId, to],
          )
        ).rows[0]?.b,
      ),
    );
  }

  /**
   * Cálculo de la conciliación a fin de mes:
   *   saldo contable = saldo del banco + movimientos del ERP aún no llegados al banco − líneas del banco aún sin registrar.
   * Los movimientos del ERP anteriores al primer estado de cuenta importado se dan por conciliados (ya están en el
   * saldo inicial del banco).
   */
  async computeReconciliation(db: Db, companyId: string, moneyAccountId: string, period: string, statementBalance?: number | null) {
    const ma = await this.moneyAccount(db, companyId, moneyAccountId);
    const end = monthEnd(period);
    const first = (await db.query(`SELECT MIN(line_date)::text d FROM bank_statement_lines WHERE money_account_id = $1`, [ma.id])).rows[0]?.d as string | null;
    const lastBal = (
      await db.query(
        `SELECT balance::float b, line_date::text d FROM bank_statement_lines WHERE money_account_id = $1 AND line_date <= $2::date AND balance IS NOT NULL
         ORDER BY line_date DESC, created_at DESC LIMIT 1`,
        [ma.id, end],
      )
    ).rows[0];
    const ledger = await this.ledgerOf(db, companyId, ma);
    const book = await this.ledgerBalance(db, companyId, ledger.id, end);
    const pendingItems = first ? await this.bookItems(db, companyId, ma.id, { from: first, to: end, unmatchedOnly: true }) : [];
    const pendingLines = (
      await db.query(
        `SELECT id, line_date::text line_date, description, reference, amount::float amount FROM bank_statement_lines
         WHERE money_account_id = $1 AND status = 'pending' AND line_date <= $2::date ORDER BY line_date`,
        [ma.id, end],
      )
    ).rows;
    const pendingBook = r2(pendingItems.reduce((s, i) => s + i.amount, 0));
    const pendingBank = r2(pendingLines.reduce((s: number, l: any) => s + num(l.amount), 0));
    const statement = statementBalance !== undefined && statementBalance !== null && Number.isFinite(statementBalance) ? r2(statementBalance) : lastBal ? r2(lastBal.b) : null;
    const explained = statement === null ? null : r2(statement + pendingBook - pendingBank);
    return {
      account: { id: ma.id, name: ma.name, kind: ma.kind },
      period,
      end,
      ledger_account_id: ledger.id,
      shared_ledger: ledger.shared,
      first_statement_date: first,
      statement_balance: statement,
      statement_balance_date: lastBal?.d ?? null,
      book_balance: book,
      pending_book: pendingBook,
      pending_bank: pendingBank,
      explained_book: explained,
      difference: explained === null ? null : r2(book - explained),
      pending_items: pendingItems,
      pending_lines: pendingLines,
    };
  }

  async reconciliation(companyId: string, q: any) {
    const period = PERIOD.test(String(q?.period ?? '')) ? String(q.period) : todayEc().slice(0, 7);
    const sb = q?.statement_balance !== undefined && q.statement_balance !== '' ? Number(q.statement_balance) : null;
    const calc = await this.computeReconciliation(this.db as Db, companyId, String(q?.money_account_id ?? ''), period, sb);
    const saved = (
      await this.db.query(
        `SELECT r.id, r.status, r.statement_balance::float statement_balance, r.book_balance::float book_balance, r.closed_at, u.full_name closed_by_name
         FROM bank_reconciliations r LEFT JOIN users u ON u.id = r.closed_by WHERE r.money_account_id = $1 AND r.period = $2 AND r.status = 'closed'`,
        [calc.account.id, period],
      )
    ).rows[0];
    const history = (
      await this.db.query(
        `SELECT r.id, r.period, r.status, r.statement_balance::float statement_balance, r.book_balance::float book_balance, r.closed_at, r.reopen_reason
         FROM bank_reconciliations r WHERE r.money_account_id = $1 ORDER BY r.period DESC, r.closed_at DESC LIMIT 24`,
        [calc.account.id],
      )
    ).rows;
    return { ...calc, saved: saved ?? null, history };
  }

  async closeReconciliation(companyId: string, userId: string, body: any) {
    const period = String(body?.period ?? '');
    if (!PERIOD.test(period)) throw new BadRequestException('Mes no válido.');
    if (`${period}-01` > todayEc()) throw new BadRequestException('Ese mes aún no empieza.');
    const sb = body?.statement_balance !== undefined && body.statement_balance !== '' ? Number(String(body.statement_balance).replace(',', '.')) : null;
    const out = await this.tx(async (client) => {
      const calc = await this.computeReconciliation(client, companyId, String(body?.money_account_id ?? ''), period, sb);
      if (calc.statement_balance === null) throw new BadRequestException('Escribe el saldo final del estado de cuenta.');
      if (calc.shared_ledger) {
        const others = (await client.query(`SELECT COUNT(*)::int n FROM money_accounts WHERE company_id = $1 AND ledger_account_id IS NULL AND id <> $2`, [companyId, calc.account.id])).rows[0].n;
        if (others > 0) throw new BadRequestException('Esta cuenta comparte la cuenta contable por defecto con otras: asígnale su propia cuenta en Contabilidad → Cuentas por forma de pago para poder conciliarla.');
      }
      if (Math.abs(calc.difference ?? 0) > 0.01) throw new ConflictException(`Queda una diferencia sin explicar de $${calc.difference!.toFixed(2)}: revisa las líneas y movimientos pendientes.`);
      const dup = await client.query(`SELECT 1 FROM bank_reconciliations WHERE money_account_id = $1 AND period = $2 AND status = 'closed'`, [calc.account.id, period]);
      if (dup.rowCount) throw new ConflictException('Esa conciliación ya está cerrada.');
      const row = (
        await client.query(
          `INSERT INTO bank_reconciliations (company_id, money_account_id, period, statement_balance, book_balance, pending_book, pending_bank, detail, closed_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9) RETURNING id`,
          [
            companyId,
            calc.account.id,
            period,
            calc.statement_balance,
            calc.book_balance,
            calc.pending_book,
            calc.pending_bank,
            JSON.stringify({ pending_items: calc.pending_items, pending_lines: calc.pending_lines, statement_balance_date: calc.statement_balance_date }),
            userId,
          ],
        )
      ).rows[0];
      return row;
    });
    await this.audit(companyId, userId, 'recon.close', out.id, { period });
    return out;
  }

  async reopenReconciliation(companyId: string, userId: string, id: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se reabre.');
    const r = await this.db.query(
      `UPDATE bank_reconciliations SET status = 'reopened', reopened_by = $3, reopened_at = now(), reopen_reason = $4 WHERE id = $1 AND company_id = $2 AND status = 'closed'
       AND NOT EXISTS (SELECT 1 FROM bank_reconciliations n WHERE n.money_account_id = bank_reconciliations.money_account_id AND n.period > bank_reconciliations.period AND n.status = 'closed')
       RETURNING id`,
      [id, companyId, userId, reason],
    );
    if (!r.rowCount) throw new ConflictException('No se puede reabrir: no está cerrada o hay un mes posterior cerrado (reábrelo primero).');
    await this.audit(companyId, userId, 'recon.reopen', id, { reason });
    return { success: true };
  }

  // ═══ Flujo de caja proyectado ══════════════════════════════════════════════

  async settings(companyId: string) {
    const s = (await this.db.query(`SELECT min_balance::float min_balance, sri_due_enabled FROM treasury_settings WHERE company_id = $1`, [companyId])).rows[0];
    return s ?? { min_balance: 0, sri_due_enabled: true };
  }

  async saveSettings(companyId: string, userId: string, body: any) {
    const min = r2(num(body?.min_balance));
    if (min < 0) throw new BadRequestException('El saldo mínimo no puede ser negativo.');
    const sri = body?.sri_due_enabled !== false;
    await this.db.query(
      `INSERT INTO treasury_settings (company_id, min_balance, sri_due_enabled, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (company_id) DO UPDATE SET min_balance = EXCLUDED.min_balance, sri_due_enabled = EXCLUDED.sri_due_enabled, updated_at = now()`,
      [companyId, min, sri],
    );
    await this.audit(companyId, userId, 'cashflow.config', null, { min, sri });
    return { min_balance: min, sri_due_enabled: sri };
  }

  async recurring(companyId: string) {
    return (
      await this.db.query(
        `SELECT id, name, direction, amount::float amount, frequency, day_of, start_date::text start_date, end_date::text end_date, is_active
         FROM cashflow_recurring WHERE company_id = $1 ORDER BY is_active DESC, direction DESC, name`,
        [companyId],
      )
    ).rows;
  }

  private recurringData(body: any) {
    const name = String(body?.name ?? '').trim().slice(0, 120);
    if (name.length < 2) throw new BadRequestException('Escribe el nombre (ej.: Arriendo local norte).');
    const direction = body?.direction === 'in' ? 'in' : 'out';
    const amount = r2(num(String(body?.amount ?? '').replace(',', '.')));
    if (!(amount > 0)) throw new BadRequestException('Escribe el monto.');
    const frequency = ['weekly', 'biweekly', 'monthly', 'yearly'].includes(body?.frequency) ? body.frequency : 'monthly';
    const day = Math.round(num(body?.day_of)) || 1;
    if (day < 1 || day > (frequency === 'weekly' || frequency === 'biweekly' ? 7 : 31)) throw new BadRequestException('Día no válido.');
    const start = DATE.test(String(body?.start_date ?? '')) ? String(body.start_date) : todayEc();
    const end = DATE.test(String(body?.end_date ?? '')) ? String(body.end_date) : null;
    if (end && end < start) throw new BadRequestException('La fecha final es anterior a la inicial.');
    return { name, direction, amount, frequency, day, start, end, active: body?.is_active !== false };
  }

  async saveRecurring(companyId: string, userId: string, id: string | null, body: any) {
    const d = this.recurringData(body);
    let row;
    if (!id) {
      row = (
        await this.db.query(
          `INSERT INTO cashflow_recurring (company_id, name, direction, amount, frequency, day_of, start_date, end_date, is_active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [companyId, d.name, d.direction, d.amount, d.frequency, d.day, d.start, d.end, d.active],
        )
      ).rows[0];
    } else {
      if (!UUID.test(id)) throw new BadRequestException('No válido.');
      row = (
        await this.db.query(
          `UPDATE cashflow_recurring SET name = $3, direction = $4, amount = $5, frequency = $6, day_of = $7, start_date = $8, end_date = $9, is_active = $10, updated_at = now()
           WHERE id = $1 AND company_id = $2 RETURNING id`,
          [id, companyId, d.name, d.direction, d.amount, d.frequency, d.day, d.start, d.end, d.active],
        )
      ).rows[0];
      if (!row) throw new NotFoundException('No encontrado.');
    }
    await this.audit(companyId, userId, 'cashflow.fixed', row.id, d);
    return row;
  }

  async adjustments(companyId: string) {
    return (
      await this.db.query(
        `SELECT id, name, direction, amount::float amount, flow_date::text flow_date, is_active FROM cashflow_adjustments WHERE company_id = $1 AND flow_date >= CURRENT_DATE - 30 ORDER BY flow_date`,
        [companyId],
      )
    ).rows;
  }

  async saveAdjustment(companyId: string, userId: string, id: string | null, body: any) {
    const name = String(body?.name ?? '').trim().slice(0, 120);
    if (name.length < 2) throw new BadRequestException('Describe el escenario (ej.: Cobro grande de cliente X).');
    const direction = body?.direction === 'in' ? 'in' : 'out';
    const amount = r2(num(String(body?.amount ?? '').replace(',', '.')));
    if (!(amount > 0)) throw new BadRequestException('Escribe el monto.');
    const date = String(body?.flow_date ?? '');
    if (!DATE.test(date)) throw new BadRequestException('Fecha no válida.');
    const active = body?.is_active !== false;
    let row;
    if (!id) {
      row = (
        await this.db.query(`INSERT INTO cashflow_adjustments (company_id, name, direction, amount, flow_date, is_active, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [
          companyId,
          name,
          direction,
          amount,
          date,
          active,
          userId,
        ])
      ).rows[0];
    } else {
      if (!UUID.test(id)) throw new BadRequestException('No válido.');
      row = (
        await this.db.query(`UPDATE cashflow_adjustments SET name = $3, direction = $4, amount = $5, flow_date = $6, is_active = $7 WHERE id = $1 AND company_id = $2 RETURNING id`, [
          id,
          companyId,
          name,
          direction,
          amount,
          date,
          active,
        ])
      ).rows[0];
      if (!row) throw new NotFoundException('No encontrado.');
    }
    return row;
  }

  async deleteAdjustment(companyId: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('No válido.');
    await this.db.query(`DELETE FROM cashflow_adjustments WHERE id = $1 AND company_id = $2`, [id, companyId]);
    return { success: true };
  }

  /**
   * Proyección: saldo de hoy en cajas y bancos (contabilidad) + cobros por vencer − pagos por vencer − SRI ± gastos
   * fijos ± ajustes, por semana (13) o por mes (6). Lo vencido por pagar cae en el primer período; lo vencido por
   * cobrar se muestra aparte y solo se suma si se pide.
   */
  async cashflow(companyId: string, q: any) {
    const mode = q?.mode === 'month' ? 'month' : 'week';
    const includeOverdue = q?.include_overdue === 'true' || q?.include_overdue === true;
    const today = todayEc();
    const buckets: Array<{ from: string; to: string; label: string }> = [];
    if (mode === 'week') {
      const dow = ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
      let start = today;
      let end = addDays(today, 7 - dow);
      for (let i = 0; i < 13; i++) {
        buckets.push({ from: start, to: end, label: i === 0 ? 'Esta semana' : `Semana del ${start.slice(8, 10)}/${start.slice(5, 7)}` });
        start = addDays(end, 1);
        end = addDays(start, 6);
      }
    } else {
      const [y, m] = today.split('-').map(Number);
      for (let i = 0; i < 6; i++) {
        const yy = y + Math.floor((m - 1 + i) / 12);
        const mm = ((m - 1 + i) % 12) + 1;
        const p = `${yy}-${String(mm).padStart(2, '0')}`;
        buckets.push({ from: i === 0 ? today : `${p}-01`, to: monthEnd(p), label: p });
      }
    }
    const horizon = buckets[buckets.length - 1].to;

    const client = await this.db.getPool().connect();
    let map: Map<string, string>;
    try {
      map = await this.accounting.ensureChart(client, companyId);
    } finally {
      client.release();
    }
    const [settings, company, moneyLedgers] = await Promise.all([
      this.settings(companyId),
      this.db.query(`SELECT tax_id FROM companies WHERE id = $1`, [companyId]),
      this.db.query(`SELECT DISTINCT ledger_account_id id FROM money_accounts WHERE company_id = $1 AND ledger_account_id IS NOT NULL AND is_active`, [companyId]),
    ]);
    const cashAccounts = [...new Set([map.get('cash'), map.get('bank'), ...moneyLedgers.rows.map((r: any) => String(r.id))].filter(Boolean))] as string[];
    const balances = (
      await this.db.query(
        `SELECT a.id, a.code, a.name, a.system_key, COALESCE(SUM(l.debit - l.credit), 0)::float balance
         FROM accounting_accounts a LEFT JOIN journal_entry_lines l ON l.account_id = a.id LEFT JOIN journal_entries e ON e.id = l.entry_id AND e.entry_date <= $3::date
         WHERE a.company_id = $1 AND (a.id = ANY($2::uuid[]) OR a.system_key IN ('iva_collected', 'iva_paid', 'tax_credit_iva', 'withholding_renta', 'withholding_iva', 'ice_collected'))
           AND (l.id IS NULL OR e.id IS NOT NULL)
         GROUP BY a.id ORDER BY a.code`,
        [companyId, cashAccounts, today],
      )
    ).rows.map((r: any) => ({ ...r, balance: r2(r.balance) }));
    const opening = r2(balances.filter((b: any) => cashAccounts.includes(b.id)).reduce((s: number, b: any) => s + b.balance, 0));
    const bal = (key: string) => balances.find((b: any) => b.system_key === key)?.balance ?? 0;

    type Flow = { date: string; direction: 'in' | 'out'; amount: number; source: string; label: string; ref_id?: string | null; overdue?: boolean };
    const flows: Flow[] = [];

    const recs = (
      await this.db.query(
        `SELECT r.id, COALESCE(r.due_date, r.document_date)::text due, (r.total - r.paid_amount)::float balance, r.document_number, COALESCE(NULLIF(c.business_name, ''), c.name) customer
         FROM receivables r LEFT JOIN customers c ON c.id = r.customer_id
         WHERE r.company_id = $1 AND r.status IN ('open', 'partial') AND COALESCE(r.due_date, r.document_date) <= $2::date`,
        [companyId, horizon],
      )
    ).rows;
    let overdueReceivable = 0;
    for (const r of recs) {
      const amt = r2(r.balance);
      if (amt <= 0) continue;
      const overdue = r.due < today;
      if (overdue) overdueReceivable = r2(overdueReceivable + amt);
      if (overdue && !includeOverdue) continue;
      flows.push({ date: overdue ? today : r.due, direction: 'in', amount: amt, source: 'receivable', label: `Cobro ${r.document_number ?? ''}${r.customer ? ` · ${r.customer}` : ''}`, ref_id: r.id, overdue });
    }
    const pays = (
      await this.db.query(
        `SELECT p.id, COALESCE(p.due_date, p.document_date, CURRENT_DATE)::text due, (p.total - p.paid_amount)::float balance, p.document_number, p.supplier_name, p.source_type
         FROM payables p WHERE p.company_id = $1 AND p.status IN ('open', 'partial') AND COALESCE(p.due_date, p.document_date, CURRENT_DATE) <= $2::date`,
        [companyId, horizon],
      )
    ).rows;
    let overduePayable = 0;
    for (const p of pays) {
      const amt = r2(p.balance);
      if (amt <= 0) continue;
      const overdue = p.due < today;
      if (overdue) overduePayable = r2(overduePayable + amt);
      const what = p.source_type === 'import_customs' ? 'Tributos de importación' : p.source_type === 'import' || p.source_type === 'import_cost' ? 'Importación' : 'Pago';
      flows.push({ date: overdue ? today : p.due, direction: 'out', amount: amt, source: 'payable', label: `${what} · ${p.supplier_name ?? ''}${p.document_number ? ` ${p.document_number}` : ''}`, ref_id: p.id, overdue });
    }

    // SRI: IVA por pagar (cobrado − pagado − retenciones que nos hicieron), ICE y retenciones hechas a proveedores.
    let sri: { date: string | null; amount: number; detail: Record<string, number> } = { date: null, amount: 0, detail: {} };
    if (settings.sri_due_enabled) {
      const due = nextSriDue(company.rows[0]?.tax_id, today);
      const iva = r2(Math.max(0, bal('iva_collected') * -1 - bal('iva_paid') - bal('tax_credit_iva')));
      const detail = { iva, ice: r2(-bal('ice_collected')), withholding_renta: r2(-bal('withholding_renta')), withholding_iva: r2(-bal('withholding_iva')) };
      const amount = r2(Math.max(0, detail.iva) + Math.max(0, detail.ice) + Math.max(0, detail.withholding_renta) + Math.max(0, detail.withholding_iva));
      sri = { date: due, amount, detail };
      if (due && amount > 0 && due <= horizon) flows.push({ date: due, direction: 'out', amount, source: 'sri', label: 'SRI: IVA, ICE y retenciones (estimado según contabilidad)' });
    }

    for (const r of await this.recurring(companyId)) {
      if (!r.is_active) continue;
      for (const d of occurrences(r, today, horizon)) flows.push({ date: d, direction: r.direction, amount: r2(r.amount), source: 'recurring', label: r.name, ref_id: r.id });
    }
    for (const a of await this.adjustments(companyId)) {
      if (!a.is_active || a.flow_date < today || a.flow_date > horizon) continue;
      flows.push({ date: a.flow_date, direction: a.direction, amount: r2(a.amount), source: 'adjustment', label: `Escenario: ${a.name}`, ref_id: a.id });
    }

    let running = opening;
    const out = buckets.map((b, i) => {
      const inside = flows.filter((f) => f.date >= b.from && f.date <= b.to);
      const income = r2(inside.filter((f) => f.direction === 'in').reduce((s, f) => s + f.amount, 0));
      const outflow = r2(inside.filter((f) => f.direction === 'out').reduce((s, f) => s + f.amount, 0));
      const openingB = running;
      running = r2(running + income - outflow);
      return { index: i, ...b, opening: openingB, income, outflow, net: r2(income - outflow), closing: running, below_min: running < settings.min_balance };
    });
    return {
      mode,
      today,
      opening,
      opening_accounts: balances.filter((b: any) => cashAccounts.includes(b.id)),
      min_balance: settings.min_balance,
      include_overdue: includeOverdue,
      overdue_receivable: overdueReceivable,
      overdue_payable: overduePayable,
      sri,
      buckets: out,
      flows: flows.sort((a, b) => a.date.localeCompare(b.date)),
      first_below_min: out.find((b) => b.below_min) ?? null,
    };
  }
}
