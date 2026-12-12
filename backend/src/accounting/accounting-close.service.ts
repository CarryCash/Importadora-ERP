import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { AccountingService, type EntryLineInput } from './accounting.service';

/*
 * Contabilidad D77:
 *   - Períodos: cierre y reapertura de mes, cierre de año (asiento que lleva ingresos y gastos a «Utilidad o
 *     pérdida del ejercicio»), política para movimientos fechados en un mes cerrado.
 *   - Estados financieros: Balance general y Estado de resultados (con comparación y centro de costo).
 *   - Cuenta contable por forma de pago.
 *   - Revisión de Mercadería en tránsito por importación, con asiento propuesto que el contador aprueba.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;
const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

/** Último día de un mes AAAA-MM. */
function monthEnd(period: string) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Mismo período un año antes (para comparar). */
function minusYear(date: string) {
  const y = Number(date.slice(0, 4)) - 1;
  const md = date.slice(5);
  return md === '02-29' ? `${y}-02-28` : `${y}-${md}`;
}

export interface StatementRow {
  id: string;
  code: string;
  name: string;
  parent_code: string | null;
  account_type: string;
  amount: number;
  previous: number;
}

@Injectable()
export class AccountingCloseService {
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
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'accounting', $4, 200, $5::jsonb)`,
      [companyId, userId, action, id, JSON.stringify(changes ?? {})],
    );
  }

  // ═══ Períodos ══════════════════════════════════════════════════════════════

  async periods(companyId: string, q: any) {
    const year = Number(q?.year) || Number(todayEc().slice(0, 4));
    const [periods, counts, settings, closing] = await Promise.all([
      this.db.query(
        `SELECT p.period, p.status, p.closed_at, cu.full_name closed_by_name, p.reopened_at, ru.full_name reopened_by_name, p.reopen_reason
         FROM accounting_periods p LEFT JOIN users cu ON cu.id = p.closed_by LEFT JOIN users ru ON ru.id = p.reopened_by
         WHERE p.company_id = $1 AND p.period LIKE $2`,
        [companyId, `${year}-%`],
      ),
      this.db.query(
        `SELECT to_char(entry_date, 'YYYY-MM') period, COUNT(*)::int entries, COALESCE(SUM(total_debit), 0)::float total
         FROM journal_entries WHERE company_id = $1 AND EXTRACT(YEAR FROM entry_date) = $2 GROUP BY 1`,
        [companyId, year],
      ),
      this.db.query(`SELECT closed_period_policy FROM accounting_settings WHERE company_id = $1`, [companyId]),
      this.db.query(
        `SELECT f.id, f.net_result::float net_result, f.closed_at, u.full_name closed_by_name, e.entry_number
         FROM fiscal_year_closings f LEFT JOIN users u ON u.id = f.closed_by LEFT JOIN journal_entries e ON e.id = f.entry_id
         WHERE f.company_id = $1 AND f.fiscal_year = $2 AND f.status = 'closed'`,
        [companyId, year],
      ),
    ]);
    const byPeriod = new Map(periods.rows.map((r) => [r.period, r]));
    const byCount = new Map(counts.rows.map((r) => [r.period, r]));
    const months = Array.from({ length: 12 }, (_, i) => {
      const period = `${year}-${String(i + 1).padStart(2, '0')}`;
      const p = byPeriod.get(period);
      const c = byCount.get(period);
      return { period, status: p?.status ?? 'open', entries: c?.entries ?? 0, total: r2(num(c?.total)), ...(p ?? {}), period_label: period };
    });
    return {
      year,
      months,
      policy: settings.rows[0]?.closed_period_policy ?? 'next_open',
      year_closing: closing.rows[0] ?? null,
    };
  }

  async setPolicy(companyId: string, userId: string, body: any) {
    const policy = body?.closed_period_policy === 'reject' ? 'reject' : 'next_open';
    await this.db.query(
      `INSERT INTO accounting_settings (company_id, closed_period_policy, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (company_id) DO UPDATE SET closed_period_policy = EXCLUDED.closed_period_policy, updated_at = now()`,
      [companyId, policy],
    );
    await this.audit(companyId, userId, 'policy.update', null, { policy });
    return { closed_period_policy: policy };
  }

  async closeMonth(companyId: string, userId: string, period: string) {
    if (!PERIOD.test(period)) throw new BadRequestException('Mes no válido (AAAA-MM).');
    if (`${period}-01` > todayEc()) throw new BadRequestException('No se cierra un mes que aún no empieza.');
    const pending = await this.db.query(
      `SELECT COUNT(*)::int n FROM journal_entries WHERE company_id = $1 AND to_char(entry_date, 'YYYY-MM') = $2 AND ABS(total_debit - total_credit) > 0.01`,
      [companyId, period],
    );
    if (pending.rows[0].n) throw new ConflictException(`Hay ${pending.rows[0].n} asientos descuadrados en ${period}: corrígelos antes de cerrar.`);
    await this.db.query(
      `INSERT INTO accounting_periods (company_id, period, status, closed_at, closed_by) VALUES ($1, $2, 'closed', now(), $3)
       ON CONFLICT (company_id, period) DO UPDATE SET status = 'closed', closed_at = now(), closed_by = $3`,
      [companyId, period, userId],
    );
    await this.audit(companyId, userId, 'period.close', null, { period });
    return { period, status: 'closed' };
  }

  async reopenMonth(companyId: string, userId: string, period: string, body: any) {
    if (!PERIOD.test(period)) throw new BadRequestException('Mes no válido (AAAA-MM).');
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se reabre el mes.');
    const yearClosed = await this.db.query(
      `SELECT 1 FROM fiscal_year_closings WHERE company_id = $1 AND fiscal_year = $2 AND status = 'closed'`,
      [companyId, Number(period.slice(0, 4))],
    );
    if (yearClosed.rowCount) throw new ConflictException(`El año ${period.slice(0, 4)} está cerrado: revierte primero el cierre de año.`);
    const r = await this.db.query(
      `UPDATE accounting_periods SET status = 'open', reopened_at = now(), reopened_by = $3, reopen_reason = $4
       WHERE company_id = $1 AND period = $2 AND status = 'closed' RETURNING period`,
      [companyId, period, userId, reason],
    );
    if (!r.rowCount) throw new NotFoundException('Ese mes no está cerrado.');
    await this.audit(companyId, userId, 'period.reopen', null, { period, reason });
    return { period, status: 'open' };
  }

  /**
   * Cierre de año: exige los 12 meses cerrados. Asiento al 31 de diciembre que deja en cero las cuentas de
   * ingresos, costos y gastos del año y lleva la diferencia a «Utilidad o pérdida del ejercicio».
   */
  async closeYear(companyId: string, userId: string, year: number) {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadRequestException('Año no válido.');
    const out = await this.tx(async (client) => {
      const closedMonths = (
        await client.query(`SELECT COUNT(*)::int n FROM accounting_periods WHERE company_id = $1 AND period LIKE $2 AND status = 'closed'`, [
          companyId,
          `${year}-%`,
        ])
      ).rows[0].n;
      if (closedMonths < 12) throw new ConflictException(`Cierra primero los 12 meses de ${year} (van ${closedMonths}).`);
      const already = await client.query(`SELECT 1 FROM fiscal_year_closings WHERE company_id = $1 AND fiscal_year = $2 AND status = 'closed' FOR UPDATE`, [
        companyId,
        year,
      ]);
      if (already.rowCount) throw new ConflictException(`El año ${year} ya está cerrado.`);
      const map = await this.accounting.ensureChart(client, companyId);
      const resultAcc = map.get('period_result');
      if (!resultAcc) throw new BadRequestException('Falta la cuenta «Utilidad o pérdida del ejercicio» (clave period_result) en el plan de cuentas.');
      const rows = (
        await client.query(
          `SELECT l.account_id, l.cost_center_id, a.code, COALESCE(SUM(l.debit), 0)::float d, COALESCE(SUM(l.credit), 0)::float c
           FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounting_accounts a ON a.id = l.account_id
           WHERE l.company_id = $1 AND a.account_type IN ('income', 'cost', 'expense')
             AND e.entry_date BETWEEN $2::date AND $3::date AND e.source_type NOT IN ('year_close', 'year_close_void')
           GROUP BY l.account_id, l.cost_center_id, a.code ORDER BY a.code`,
          [companyId, `${year}-01-01`, `${year}-12-31`],
        )
      ).rows;
      const lines: EntryLineInput[] = [];
      let net = 0; // positivo = utilidad
      for (const r of rows) {
        const bal = r2(r.d - r.c); // saldo deudor
        if (Math.abs(bal) < 0.005) continue;
        lines.push(
          bal > 0
            ? { accountId: r.account_id, description: `Cierre ${year} ${r.code}`, debit: 0, credit: bal, costCenterId: r.cost_center_id }
            : { accountId: r.account_id, description: `Cierre ${year} ${r.code}`, debit: -bal, credit: 0, costCenterId: r.cost_center_id },
        );
        net = r2(net - bal);
      }
      if (!lines.length) throw new ConflictException(`No hay movimientos de resultados en ${year}.`);
      lines.push(
        net >= 0
          ? { accountId: resultAcc, description: `Utilidad del ejercicio ${year}`, debit: 0, credit: net }
          : { accountId: resultAcc, description: `Pérdida del ejercicio ${year}`, debit: -net, credit: 0 },
      );
      const entryId = await this.accounting.postEntry(client, {
        companyId,
        entryDate: `${year}-12-31`,
        sourceType: 'year_close',
        description: `Cierre del ejercicio ${year}: resultado ${net >= 0 ? 'utilidad' : 'pérdida'} $${Math.abs(net).toFixed(2)}`,
        userId,
        lines,
        refType: 'fiscal_year',
        allowClosedPeriod: true,
      });
      await client.query(
        `INSERT INTO fiscal_year_closings (company_id, fiscal_year, entry_id, net_result, closed_by) VALUES ($1, $2, $3, $4, $5)`,
        [companyId, year, entryId, net, userId],
      );
      return { entry_id: entryId, net_result: net };
    });
    await this.audit(companyId, userId, 'year.close', out.entry_id, { year, net: out.net_result });
    return out;
  }

  async revertYear(companyId: string, userId: string, year: number, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se revierte el cierre.');
    await this.tx(async (client) => {
      const f = (
        await client.query(`SELECT id, entry_id FROM fiscal_year_closings WHERE company_id = $1 AND fiscal_year = $2 AND status = 'closed' FOR UPDATE`, [
          companyId,
          year,
        ])
      ).rows[0];
      if (!f) throw new NotFoundException('Ese año no está cerrado.');
      const lines = (await client.query(`SELECT account_id, description, debit, credit, cost_center_id FROM journal_entry_lines WHERE entry_id = $1`, [f.entry_id])).rows;
      const orig = (await client.query(`SELECT entry_number FROM journal_entries WHERE id = $1`, [f.entry_id])).rows[0];
      const revId = await this.accounting.postEntry(client, {
        companyId,
        entryDate: `${year}-12-31`,
        sourceType: 'year_close_void',
        description: `Reverso cierre ${year} (${orig?.entry_number}): ${reason}`,
        userId,
        lines: lines.map((l: any) => ({ accountId: l.account_id, description: `Reverso: ${l.description ?? ''}`, debit: num(l.credit), credit: num(l.debit), costCenterId: l.cost_center_id })),
        refType: 'fiscal_year',
        allowClosedPeriod: true,
      });
      await client.query(`UPDATE journal_entries SET status = 'reversed', reversed_entry_id = $2 WHERE id = $1`, [f.entry_id, revId]);
      await client.query(`UPDATE fiscal_year_closings SET status = 'reverted', reverted_at = now(), reverted_by = $2, revert_reason = $3 WHERE id = $1`, [f.id, userId, reason]);
    });
    await this.audit(companyId, userId, 'year.revert', null, { year, reason });
    return { success: true };
  }

  // ═══ Estados financieros ═══════════════════════════════════════════════════

  private async balances(companyId: string, from: string | null, to: string, costCenterId: string | null, excludeClosing: boolean) {
    const params: unknown[] = [companyId, to];
    let range = 'e.entry_date <= $2::date';
    if (from) {
      params.push(from);
      range += ` AND e.entry_date >= $${params.length}::date`;
    }
    let cc = '';
    if (costCenterId) {
      params.push(costCenterId);
      cc = ` AND l.cost_center_id = $${params.length}`;
    }
    const closing = excludeClosing ? ` AND e.source_type NOT IN ('year_close', 'year_close_void')` : '';
    return (
      await this.db.query(
        `SELECT l.account_id, COALESCE(SUM(l.debit), 0)::float d, COALESCE(SUM(l.credit), 0)::float c
         FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.company_id = $1 AND ${range}${cc}${closing}
         GROUP BY l.account_id`,
        params,
      )
    ).rows as Array<{ account_id: string; d: number; c: number }>;
  }

  private async chart(companyId: string) {
    return (
      await this.db.query(
        `SELECT id, code, name, parent_code, account_type, normal_side, is_group FROM accounting_accounts WHERE company_id = $1 ORDER BY code`,
        [companyId],
      )
    ).rows;
  }

  /** Signo de presentación: activos, costos y gastos en saldo deudor; pasivo, patrimonio e ingresos en acreedor. */
  private signed(type: string, d: number, c: number) {
    return ['asset', 'cost', 'expense'].includes(type) ? r2(d - c) : r2(c - d);
  }

  private rows(chart: any[], cur: Map<string, { d: number; c: number }>, prev: Map<string, { d: number; c: number }>, types: string[]): StatementRow[] {
    return chart
      .filter((a) => !a.is_group && types.includes(a.account_type))
      .map((a) => {
        const x = cur.get(a.id) ?? { d: 0, c: 0 };
        const y = prev.get(a.id) ?? { d: 0, c: 0 };
        return { id: a.id, code: a.code, name: a.name, parent_code: a.parent_code, account_type: a.account_type, amount: this.signed(a.account_type, x.d, x.c), previous: this.signed(a.account_type, y.d, y.c) };
      })
      .filter((r) => Math.abs(r.amount) >= 0.005 || Math.abs(r.previous) >= 0.005);
  }

  private dates(q: any) {
    const today = todayEc();
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : today;
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${to.slice(0, 4)}-01-01`;
    if (from > to) throw new BadRequestException('La fecha inicial es posterior a la final.');
    return { from, to };
  }

  /** Estado de resultados de un período (opcional: por centro de costo), comparado con el mismo período del año anterior. */
  async incomeStatement(companyId: string, q: any) {
    const { from, to } = this.dates(q);
    const cc = UUID.test(String(q?.cost_center_id ?? '')) ? String(q.cost_center_id) : null;
    const [chart, cur, prev, centers] = await Promise.all([
      this.chart(companyId),
      this.balances(companyId, from, to, cc, true),
      this.balances(companyId, minusYear(from), minusYear(to), cc, true),
      this.db.query(`SELECT id, code, name FROM cost_centers WHERE company_id = $1 AND is_active ORDER BY code`, [companyId]),
    ]);
    const toMap = (rows: Array<{ account_id: string; d: number; c: number }>) => new Map(rows.map((r) => [r.account_id, r]));
    const curM = toMap(cur);
    const prevM = toMap(prev);
    const income = this.rows(chart, curM, prevM, ['income']);
    const costs = this.rows(chart, curM, prevM, ['cost']);
    const expenses = this.rows(chart, curM, prevM, ['expense']);
    const sum = (rs: StatementRow[], k: 'amount' | 'previous') => r2(rs.reduce((s, r) => s + r[k], 0));
    const t = (k: 'amount' | 'previous') => {
      const inc = sum(income, k);
      const cst = sum(costs, k);
      const exp = sum(expenses, k);
      return { income: inc, costs: cst, gross_profit: r2(inc - cst), expenses: exp, net_result: r2(inc - cst - exp) };
    };
    return {
      period: { from, to },
      previous_period: { from: minusYear(from), to: minusYear(to) },
      cost_center_id: cc,
      cost_centers: centers.rows,
      sections: { income, costs, expenses },
      totals: t('amount'),
      previous_totals: t('previous'),
    };
  }

  /**
   * Balance general a una fecha (comparado con la misma fecha del año anterior). Incluye en patrimonio el
   * resultado aún no cerrado (ingresos − costos − gastos acumulados sin asiento de cierre).
   */
  async balanceSheet(companyId: string, q: any) {
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : todayEc();
    const prevTo = minusYear(to);
    const [chart, cur, prev] = await Promise.all([this.chart(companyId), this.balances(companyId, null, to, null, false), this.balances(companyId, null, prevTo, null, false)]);
    const toMap = (rows: Array<{ account_id: string; d: number; c: number }>) => new Map(rows.map((r) => [r.account_id, r]));
    const curM = toMap(cur);
    const prevM = toMap(prev);
    const assets = this.rows(chart, curM, prevM, ['asset']);
    const liabilities = this.rows(chart, curM, prevM, ['liability']);
    const equity = this.rows(chart, curM, prevM, ['equity']);
    const results = this.rows(chart, curM, prevM, ['income', 'cost', 'expense']);
    const sum = (rs: StatementRow[], k: 'amount' | 'previous') => r2(rs.reduce((s, r) => s + r[k], 0));
    const openResult = (k: 'amount' | 'previous') =>
      r2(sum(results.filter((r) => r.account_type === 'income'), k) - sum(results.filter((r) => r.account_type !== 'income'), k));
    const t = (k: 'amount' | 'previous') => {
      const a = sum(assets, k);
      const l = sum(liabilities, k);
      const e = sum(equity, k);
      const res = openResult(k);
      return { assets: a, liabilities: l, equity: e, open_result: res, liabilities_and_equity: r2(l + e + res), difference: r2(a - (l + e + res)) };
    };
    return { date: to, previous_date: prevTo, sections: { assets, liabilities, equity }, totals: t('amount'), previous_totals: t('previous') };
  }

  async costCenters(companyId: string) {
    return (await this.db.query(`SELECT id, code, name FROM cost_centers WHERE company_id = $1 AND is_active ORDER BY code`, [companyId])).rows;
  }

  // ═══ Cuenta contable por forma de pago ═════════════════════════════════════

  /**
   * Bancos, procesadoras y billeteras (cuentas de dinero de la caja, D59) con su cuenta contable y las formas
   * de pago que depositan en cada una. Las formas de pago sin cuenta de dinero usan Caja o Bancos por defecto.
   */
  async paymentMethodAccounts(companyId: string) {
    const [money, methods, accounts] = await Promise.all([
      this.db.query(
        `SELECT ma.id, ma.name, ma.kind, ma.bank_name, ma.account_number, ma.is_active, ma.ledger_account_id, a.code ledger_code, a.name ledger_name
         FROM money_accounts ma LEFT JOIN accounting_accounts a ON a.id = ma.ledger_account_id
         WHERE ma.company_id = $1 ORDER BY ma.is_active DESC, ma.name`,
        [companyId],
      ),
      this.db.query(
        `SELECT id, name, kind, is_active, account_id money_account_id FROM payment_methods WHERE company_id = $1 ORDER BY is_active DESC, sort_order, name`,
        [companyId],
      ),
      this.db.query(
        `SELECT id, code, name FROM accounting_accounts WHERE company_id = $1 AND account_type = 'asset' AND NOT is_group AND is_active ORDER BY code`,
        [companyId],
      ),
    ]);
    return { money_accounts: money.rows, methods: methods.rows, accounts: accounts.rows };
  }

  async setMoneyAccountLedger(companyId: string, userId: string, id: string, body: any) {
    if (!UUID.test(id)) throw new BadRequestException('Cuenta de dinero no válida.');
    const accountId = body?.ledger_account_id ? String(body.ledger_account_id) : null;
    if (accountId) {
      if (!UUID.test(accountId)) throw new BadRequestException('Cuenta no válida.');
      const a = (await this.db.query(`SELECT account_type, is_group, is_active FROM accounting_accounts WHERE id = $1 AND company_id = $2`, [accountId, companyId])).rows[0];
      if (!a || a.is_group || !a.is_active || a.account_type !== 'asset') throw new BadRequestException('Elige una cuenta de activo (banco, tarjeta por acreditar o caja) que reciba movimientos.');
    }
    const r = await this.db.query(`UPDATE money_accounts SET ledger_account_id = $3, updated_at = now() WHERE id = $1 AND company_id = $2 RETURNING id`, [id, companyId, accountId]);
    if (!r.rowCount) throw new NotFoundException('Cuenta de dinero no encontrada.');
    await this.audit(companyId, userId, 'ledger.assign', id, { ledger_account_id: accountId });
    return { success: true };
  }

  // ═══ Mercadería en tránsito ════════════════════════════════════════════════

  /** Saldo de «Mercadería en tránsito» por importación, con el asiento propuesto para cerrarlo. */
  async transitReview(companyId: string) {
    const client = await this.db.getPool().connect();
    let map: Map<string, string>;
    try {
      map = await this.accounting.ensureChart(client, companyId);
    } finally {
      client.release();
    }
    const transit = map.get('inventory_transit');
    const inv = map.get('inventory');
    const cogs = map.get('cogs');
    if (!transit || !inv || !cogs) throw new BadRequestException('Faltan cuentas de inventario, tránsito o costo de ventas en el plan de cuentas.');
    const rows = (
      await this.db.query(
        `WITH t AS (
           SELECT CASE
                    WHEN p.source_type IN ('import', 'import_customs') THEN p.source_id
                    WHEN p.source_type = 'import_cost' THEN ic.import_id
                    WHEN g.source_type = 'import' THEN g.source_id
                    WHEN e.ref_type = 'import' THEN e.ref_id
                  END import_id,
                  l.debit - l.credit amount
           FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
           LEFT JOIN payables p ON e.ref_type = 'payable' AND p.id = e.ref_id
           LEFT JOIN import_costs ic ON p.source_type = 'import_cost' AND ic.id = p.source_id
           LEFT JOIN goods_receipts g ON e.source_type IN ('goods_receipt', 'goods_receipt_void') AND g.id = e.source_id
           WHERE l.company_id = $1 AND l.account_id = $2
         )
         SELECT t.import_id, COALESCE(SUM(t.amount), 0)::float balance,
                i.bl_number, i.status,
                (SELECT COALESCE(SUM(sm.quantity_change), 0) FROM stock_movements sm JOIN product_batches b ON b.id = sm.batch_id
                  WHERE b.import_id = t.import_id AND sm.movement_type = 'purchase')::float received,
                (SELECT COALESCE(SUM(iv.quantity), 0) FROM inventory iv JOIN product_batches b ON b.id = iv.batch_id WHERE b.import_id = t.import_id)::float on_hand
         FROM t LEFT JOIN imports i ON i.id = t.import_id
         GROUP BY t.import_id, i.bl_number, i.status
         HAVING ABS(COALESCE(SUM(t.amount), 0)) >= 0.005
         ORDER BY ABS(COALESCE(SUM(t.amount), 0)) DESC`,
        [companyId, transit],
      )
    ).rows;
    return {
      accounts: { transit, inventory: inv, cogs },
      items: rows.map((r) => {
        const balance = r2(r.balance);
        const received = num(r.received);
        const ratio = received > 0 ? Math.min(1, Math.max(0, num(r.on_hand) / received)) : 0;
        const toInventory = received > 0 ? r2(balance * ratio) : 0;
        const toCogs = r2(balance - toInventory);
        const proposal: Array<{ account_id: string; description: string; debit: number; credit: number }> = [];
        const ref = r.import_id ? `importación ${r.bl_number || r.import_id.slice(0, 8)}` : 'compras nacionales e ingresos manuales';
        const put = (acc: string, amt: number, desc: string) => {
          if (Math.abs(amt) < 0.005) return;
          proposal.push(amt > 0 ? { account_id: acc, description: desc, debit: amt, credit: 0 } : { account_id: acc, description: desc, debit: 0, credit: -amt });
        };
        put(inv, toInventory, `Diferencia de tributos a inventario · ${ref}`);
        put(cogs, toCogs, `Diferencia de tributos a costo de ventas · ${ref}`);
        put(transit, -balance, `Cierre de tránsito · ${ref}`);
        return {
          import_id: r.import_id,
          reference: ref,
          status: r.status,
          balance,
          received_units: received,
          on_hand_units: num(r.on_hand),
          // Sin recepción aún: el saldo es normal (la mercadería no llega); no se propone cerrar.
          can_close: received > 0,
          proposal: received > 0 ? proposal : [],
        };
      }),
    };
  }

  /** Asiento de cierre de tránsito aprobado por el contador (puede haber cambiado cuentas y montos). */
  async postTransitAdjustment(companyId: string, userId: string, body: any) {
    const importId = body?.import_id && UUID.test(String(body.import_id)) ? String(body.import_id) : null;
    const date = DATE.test(String(body?.entry_date ?? '')) ? String(body.entry_date) : todayEc();
    const raw: any[] = Array.isArray(body?.lines) ? body.lines : [];
    if (raw.length < 2) throw new BadRequestException('El asiento necesita al menos dos líneas.');
    const lines: EntryLineInput[] = raw.map((l) => {
      if (!UUID.test(String(l?.account_id ?? ''))) throw new BadRequestException('Cuenta no válida.');
      const debit = r2(num(l?.debit));
      const credit = r2(num(l?.credit));
      if (debit < 0 || credit < 0 || (debit > 0 && credit > 0)) throw new BadRequestException('Cada línea va solo al Debe o solo al Haber.');
      return { accountId: String(l.account_id), description: String(l?.description ?? '').slice(0, 240) || null, debit, credit };
    });
    const id = await this.tx(async (client) => {
      const ids = [...new Set(lines.map((l) => l.accountId))];
      const valid = await client.query(`SELECT id FROM accounting_accounts WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_active AND NOT is_group`, [companyId, ids]);
      if (valid.rowCount !== ids.length) throw new BadRequestException('Alguna cuenta no es de la empresa, está inactiva o es de agrupación.');
      const ref = importId ? (await client.query(`SELECT bl_number FROM imports WHERE id = $1 AND company_id = $2`, [importId, companyId])).rows[0] : null;
      if (importId && !ref) throw new NotFoundException('Importación no encontrada.');
      return this.accounting.postEntry(client, {
        companyId,
        entryDate: date,
        sourceType: 'transit_adjustment',
        description: `Cierre de mercadería en tránsito${ref ? ` · importación ${ref.bl_number || importId!.slice(0, 8)}` : ''}${body?.note ? `: ${String(body.note).slice(0, 200)}` : ''}`,
        userId,
        lines,
        refType: importId ? 'import' : null,
        refId: importId,
      });
    });
    await this.audit(companyId, userId, 'transit.adjust', id, { import_id: importId });
    return { id };
  }
}
