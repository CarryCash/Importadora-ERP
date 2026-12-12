import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { upsertImportCustomsPayable } from '../finance/payables';

type DbClient = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;
const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

export const SYSTEM_KEYS: Record<string, string> = {
  cash: 'Caja general / Cajas POS',
  bank: 'Bancos y tarjetas',
  receivables: 'Cuentas por cobrar',
  inventory: 'Inventario de mercaderías',
  iva_paid: 'IVA pagado (crédito tributario)',
  payables: 'Cuentas por pagar',
  iva_collected: 'IVA cobrado en ventas',
  advances: 'Anticipos y vales de clientes',
  equity_capital: 'Capital y resultados',
  sales: 'Ventas de mercadería',
  sales_returns: 'Devoluciones en ventas',
  cogs: 'Costo de ventas',
  expenses: 'Gastos operacionales',
  inventory_transit: 'Mercadería en tránsito y compras por liquidar',
  supplier_returns: 'Devoluciones a proveedores por cobrar',
  inventory_gain: 'Sobrantes y ajustes de inventario',
  inventory_loss: 'Pérdidas y bajas de inventario',
  tax_credit_renta: 'Retenciones en la fuente que nos hicieron',
  tax_credit_iva: 'Retenciones de IVA que nos hicieron',
  ice_collected: 'ICE cobrado por pagar',
  withholding_renta: 'Retenciones en la fuente por pagar',
  withholding_iva: 'Retenciones de IVA por pagar',
  other_income: 'Otros ingresos',
  period_result: 'Utilidad o pérdida del ejercicio',
};

const BASE_ACCOUNTS: Array<[string, string, string, string, string | null, boolean, string | null]> = [
  ['1', 'ACTIVO', 'asset', 'debit', null, true, null],
  ['1.1', 'ACTIVO CORRIENTE', 'asset', 'debit', '1', true, null],
  ['1.1.01', 'EFECTIVO Y EQUIVALENTES', 'asset', 'debit', '1.1', true, null],
  ['1.1.01.01', 'Caja general / Cajas POS', 'asset', 'debit', '1.1.01', false, 'cash'],
  ['1.1.01.02', 'Bancos y tarjetas por acreditar', 'asset', 'debit', '1.1.01', false, 'bank'],
  ['1.1.02', 'CUENTAS POR COBRAR', 'asset', 'debit', '1.1', true, null],
  ['1.1.02.01', 'Cuentas por cobrar clientes', 'asset', 'debit', '1.1.02', false, 'receivables'],
  ['1.1.02.02', 'Devoluciones a proveedores por cobrar', 'asset', 'debit', '1.1.02', false, 'supplier_returns'],
  ['1.1.03', 'INVENTARIOS', 'asset', 'debit', '1.1', true, null],
  ['1.1.03.01', 'Inventario de mercaderías', 'asset', 'debit', '1.1.03', false, 'inventory'],
  ['1.1.03.02', 'Mercadería en tránsito y compras por liquidar', 'asset', 'debit', '1.1.03', false, 'inventory_transit'],
  ['1.1.04', 'IMPUESTOS A FAVOR', 'asset', 'debit', '1.1', true, null],
  ['1.1.04.01', 'IVA pagado (crédito tributario)', 'asset', 'debit', '1.1.04', false, 'iva_paid'],
  ['1.1.04.02', 'Retenciones en la fuente que nos hicieron', 'asset', 'debit', '1.1.04', false, 'tax_credit_renta'],
  ['1.1.04.03', 'Retenciones de IVA que nos hicieron', 'asset', 'debit', '1.1.04', false, 'tax_credit_iva'],
  ['2', 'PASIVO', 'liability', 'credit', null, true, null],
  ['2.1', 'PASIVO CORRIENTE', 'liability', 'credit', '2', true, null],
  ['2.1.01', 'CUENTAS POR PAGAR', 'liability', 'credit', '2.1', true, null],
  ['2.1.01.01', 'Proveedores y cuentas por pagar', 'liability', 'credit', '2.1.01', false, 'payables'],
  ['2.1.02', 'OBLIGACIONES TRIBUTARIAS', 'liability', 'credit', '2.1', true, null],
  ['2.1.02.01', 'IVA cobrado en ventas por pagar', 'liability', 'credit', '2.1.02', false, 'iva_collected'],
  ['2.1.02.02', 'ICE cobrado por pagar', 'liability', 'credit', '2.1.02', false, 'ice_collected'],
  ['2.1.02.03', 'Retenciones en la fuente por pagar', 'liability', 'credit', '2.1.02', false, 'withholding_renta'],
  ['2.1.02.04', 'Retenciones de IVA por pagar', 'liability', 'credit', '2.1.02', false, 'withholding_iva'],
  ['2.1.03', 'ANTICIPOS Y VALES DE CLIENTES', 'liability', 'credit', '2.1', true, null],
  ['2.1.03.01', 'Anticipos y notas de crédito clientes', 'liability', 'credit', '2.1.03', false, 'advances'],
  ['3', 'PATRIMONIO', 'equity', 'credit', null, true, null],
  ['3.1.01.01', 'Capital y resultados acumulados', 'equity', 'credit', '3', false, 'equity_capital'],
  ['3.1.02.01', 'Utilidad o pérdida del ejercicio', 'equity', 'credit', '3', false, 'period_result'],
  ['4', 'INGRESOS', 'income', 'credit', null, true, null],
  ['4.1.01.01', 'Ventas de mercadería', 'income', 'credit', '4', false, 'sales'],
  ['4.1.02.01', 'Devoluciones y descuentos en ventas', 'income', 'debit', '4', false, 'sales_returns'],
  ['4.2', 'OTROS INGRESOS', 'income', 'credit', '4', true, null],
  ['4.2.01.01', 'Sobrantes y ajustes de inventario', 'income', 'credit', '4.2', false, 'inventory_gain'],
  ['4.2.01.02', 'Otros ingresos (intereses, recargos y notas de débito)', 'income', 'credit', '4.2', false, 'other_income'],
  ['5', 'COSTOS Y GASTOS', 'cost', 'debit', null, true, null],
  ['5.1.01.01', 'Costo de ventas', 'cost', 'debit', '5', false, 'cogs'],
  ['5.2.01.01', 'Gastos operacionales del negocio', 'expense', 'debit', '5', false, 'expenses'],
  ['5.2.02.01', 'Pérdidas, bajas y faltantes de inventario', 'expense', 'debit', '5', false, 'inventory_loss'],
];

export interface EntryLineInput {
  accountId: string;
  description?: string | null;
  debit: number;
  credit: number;
  /** Centro de costo (D77). Si no se indica, las cuentas de resultados toman el del asiento o el de la sucursal. */
  costCenterId?: string | null;
}

/** Tipos de cuenta que llevan centro de costo (cuentas de resultados). */
const RESULT_TYPES = ['income', 'cost', 'expense'];

/** Mes siguiente en formato AAAA-MM. */
function nextPeriod(period: string) {
  const [y, m] = period.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

@Injectable()
export class AccountingService {
  constructor(private readonly db: DatabaseService) {}

  /** Garantiza que la empresa tenga el plan de cuentas base y devuelve un mapa system_key -> account_id. */
  async ensureChart(client: DbClient, companyId: string): Promise<Map<string, string>> {
    const existing = await client.query(
      `SELECT id, system_key FROM accounting_accounts WHERE company_id = $1 AND system_key IS NOT NULL AND is_active`,
      [companyId],
    );
    const expected = BASE_ACCOUNTS.filter((a) => a[6]).length;
    if (existing.rows.length < expected) {
      for (const [code, name, type, side, parent, isGroup, sysKey] of BASE_ACCOUNTS) {
        await client.query(
          `INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code, is_group, system_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT DO NOTHING`,
          [companyId, code, name, type, side, parent, isGroup, sysKey],
        );
      }
      const seeded = await client.query(
        `SELECT id, system_key FROM accounting_accounts WHERE company_id = $1 AND system_key IS NOT NULL AND is_active`,
        [companyId],
      );
      return new Map(seeded.rows.map((r) => [String(r.system_key), String(r.id)]));
    }
    return new Map(existing.rows.map((r) => [String(r.system_key), String(r.id)]));
  }

  private async nextEntryNumber(client: DbClient, companyId: string, entryDate: string): Promise<string> {
    const year = Number(entryDate.slice(0, 4)) || Number(todayEc().slice(0, 4));
    const seq = (
      await client.query(
        `INSERT INTO accounting_entry_sequences(company_id, document_year, last_sequence)
         VALUES ($1, $2, 1)
         ON CONFLICT (company_id, document_year)
         DO UPDATE SET last_sequence = accounting_entry_sequences.last_sequence + 1, updated_at = now()
         RETURNING last_sequence`,
        [companyId, year],
      )
    ).rows[0].last_sequence;
    return `AST-${year}-${String(seq).padStart(6, '0')}`;
  }

  /** Registra un asiento validando partida doble e idempotencia por evento. */
  async postEntry(
    client: DbClient,
    input: {
      companyId: string;
      branchId?: string | null;
      entryDate: string;
      sourceType: string;
      sourceId?: string | null;
      description: string;
      userId?: string | null;
      lines: EntryLineInput[];
      /** Documento al que se sincroniza el asiento por diferencias (ej. una cuenta por pagar). */
      refType?: string | null;
      refId?: string | null;
      /** Centro de costo del asiento (D77): se aplica a las líneas de resultados sin centro propio. */
      costCenterId?: string | null;
      /** Solo el cierre de año escribe en un mes cerrado. */
      allowClosedPeriod?: boolean;
    },
  ): Promise<string | null> {
    const lines = input.lines
      .map((l) => ({
        accountId: l.accountId,
        description: l.description?.slice(0, 240) ?? null,
        debit: r2(l.debit),
        credit: r2(l.credit),
      }))
      .filter((l) => l.debit > 0 || l.credit > 0);
    if (!lines.length) return null;

    if (input.sourceId) {
      const dup = await client.query(
        `SELECT id FROM journal_entries WHERE company_id = $1 AND source_type = $2 AND source_id = $3`,
        [input.companyId, input.sourceType, input.sourceId],
      );
      if (dup.rowCount) return String(dup.rows[0].id);
    }

    const totalDebit = r2(lines.reduce((s, l) => s + l.debit, 0));
    const totalCredit = r2(lines.reduce((s, l) => s + l.credit, 0));
    if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.01) {
      throw new BadRequestException(
        `Asiento descuadrado (${input.sourceType}): Debe $${totalDebit.toFixed(2)} vs Haber $${totalCredit.toFixed(2)}.`,
      );
    }

    const requested = DATE.test(input.entryDate) ? input.entryDate : todayEc();
    const manual = ['manual', 'manual_void', 'transit_adjustment', 'bank_line'].includes(input.sourceType);
    const date = input.allowClosedPeriod ? requested : await this.openDate(client, input.companyId, requested, manual);
    const number = await this.nextEntryNumber(client, input.companyId, date);

    // Centro de costo (D77): el de la línea, el del asiento o el de la sucursal; solo en cuentas de resultados.
    let defaultCc = input.costCenterId ?? null;
    if (!defaultCc && input.branchId) {
      defaultCc = (await client.query(`SELECT cost_center_id FROM branches WHERE id = $1`, [input.branchId])).rows[0]?.cost_center_id ?? null;
    }
    const types = new Map<string, string>(
      (
        await client.query(`SELECT id, account_type FROM accounting_accounts WHERE id = ANY($1::uuid[])`, [[...new Set(lines.map((l) => l.accountId))]])
      ).rows.map((r) => [String(r.id), String(r.account_type)]),
    );
    const ccFor = (l: { accountId: string }, i: number) => {
      const own = input.lines.filter((x) => r2(x.debit) > 0 || r2(x.credit) > 0)[i]?.costCenterId;
      if (own) return own;
      return RESULT_TYPES.includes(types.get(l.accountId) ?? '') ? defaultCc : null;
    };

    const entry = (
      await client.query(
        `INSERT INTO journal_entries (company_id, branch_id, entry_number, entry_date, source_type, source_id, description, status, total_debit, total_credit, created_by, ref_type, ref_id, original_date)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, 'posted', $8, $9, $10, $11, $12, $13::date) RETURNING id`,
        [
          input.companyId,
          input.branchId ?? null,
          number,
          date,
          input.sourceType,
          input.sourceId ?? null,
          input.description.slice(0, 400),
          totalDebit,
          totalCredit,
          input.userId ?? null,
          input.refType ?? null,
          input.refId ?? null,
          date !== requested ? requested : null,
        ],
      )
    ).rows[0];

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      await client.query(
        `INSERT INTO journal_entry_lines (entry_id, company_id, account_id, line_order, description, debit, credit, cost_center_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [entry.id, input.companyId, l.accountId, i + 1, l.description, l.debit, l.credit, ccFor(l, i)],
      );
    }
    return String(entry.id);
  }

  /** Cuenta contable de la forma de pago (D77): la de su banco o procesadora; null si no tiene. */
  private async methodAccount(client: DbClient, companyId: string, paymentMethodId?: string | null): Promise<string | null> {
    if (!paymentMethodId) return null;
    const r = await client.query(
      `SELECT a.id account_id FROM payment_methods pm
       JOIN money_accounts ma ON ma.id = pm.account_id
       JOIN accounting_accounts a ON a.id = ma.ledger_account_id AND a.is_active
       WHERE pm.id = $1 AND pm.company_id = $2`,
      [paymentMethodId, companyId],
    );
    return r.rows[0]?.account_id ? String(r.rows[0].account_id) : null;
  }

  // ─── Períodos (D77) ────────────────────────────────────────────────────────

  private async isClosed(client: DbClient, companyId: string, period: string) {
    return Boolean(
      (await client.query(`SELECT 1 FROM accounting_periods WHERE company_id = $1 AND period = $2 AND status = 'closed'`, [companyId, period]))
        .rowCount,
    );
  }

  /**
   * Fecha contable permitida. Si el mes está cerrado: el asiento manual se rechaza; el automático se rechaza
   * o pasa al primer día del primer mes abierto, según la configuración de la empresa.
   */
  async openDate(client: DbClient, companyId: string, date: string, manual: boolean) {
    const period = date.slice(0, 7);
    if (!(await this.isClosed(client, companyId, period))) return date;
    if (manual) throw new ConflictException(`El mes ${period} está cerrado: no se registran asientos con esa fecha. Pide reabrirlo o usa una fecha de un mes abierto.`);
    const policy = (await client.query(`SELECT closed_period_policy FROM accounting_settings WHERE company_id = $1`, [companyId])).rows[0]?.closed_period_policy ?? 'next_open';
    if (policy === 'reject') throw new ConflictException(`El mes ${period} está cerrado en contabilidad: no se puede registrar una operación con fecha ${date}.`);
    let p = nextPeriod(period);
    for (let i = 0; i < 240 && (await this.isClosed(client, companyId, p)); i++) p = nextPeriod(p);
    return `${p}-01`;
  }

  // ─── Eventos automáticos ───────────────────────────────────────────────────

  async recordSale(client: DbClient, companyId: string, saleId: string, userId?: string | null) {
    const sale = (
      await client.query(
        `SELECT id, branch_id, sale_number, sale_date::text sale_date, status, total_amount, tax, cogs_total, COALESCE(ice_total, 0) ice_total, cost_center_id
         FROM sales WHERE id = $1 AND company_id = $2`,
        [saleId, companyId],
      )
    ).rows[0];
    if (!sale || sale.status === 'cancelled') return null;

    const map = await this.ensureChart(client, companyId);
    const cashAcc = map.get('cash');
    const bankAcc = map.get('bank');
    const recAcc = map.get('receivables');
    const advAcc = map.get('advances');
    const salesAcc = map.get('sales');
    const ivaAcc = map.get('iva_collected');
    const cogsAcc = map.get('cogs');
    const invAcc = map.get('inventory');
    if (!cashAcc || !bankAcc || !recAcc || !advAcc || !salesAcc || !ivaAcc) return null;

    const total = r2(num(sale.total_amount));
    const tax = r2(num(sale.tax));
    const ice = r2(num(sale.ice_total));
    const netSales = r2(total - tax - ice);
    const cogs = r2(num(sale.cogs_total));
    if (total <= 0) return null;

    const payments = (
      await client.query(
        `SELECT sp.method, la.id account_id, COALESCE(SUM(sp.amount), 0)::float amount
         FROM sale_payments sp
         LEFT JOIN payment_methods pm ON pm.id = sp.payment_method_id AND pm.company_id = $2
         LEFT JOIN money_accounts ma ON ma.id = pm.account_id
         LEFT JOIN accounting_accounts la ON la.id = ma.ledger_account_id AND la.is_active
         WHERE sp.sale_id = $1 GROUP BY sp.method, la.id`,
        [saleId, companyId],
      )
    ).rows;
    const recRow = (
      await client.query(`SELECT COALESCE(SUM(total), 0)::float amount FROM receivables WHERE sale_id = $1 AND status <> 'void'`, [saleId])
    ).rows[0];

    const lines: EntryLineInput[] = [];
    let debited = 0;
    for (const p of payments) {
      const amt = r2(num(p.amount));
      if (amt <= 0) continue;
      if (p.method === 'credit_note') {
        lines.push({ accountId: advAcc, description: `Cruce nota de crédito/vale ${sale.sale_number}`, debit: amt, credit: 0 });
      } else if (p.account_id) {
        // D77: la forma de pago tiene su propia cuenta (banco, tarjeta por acreditar, caja).
        lines.push({ accountId: p.account_id, description: `Cobro ${p.method} ${sale.sale_number}`, debit: amt, credit: 0 });
      } else if (p.method === 'cash') {
        lines.push({ accountId: cashAcc, description: `Cobro en efectivo ${sale.sale_number}`, debit: amt, credit: 0 });
      } else {
        lines.push({ accountId: bankAcc, description: `Cobro ${p.method} ${sale.sale_number}`, debit: amt, credit: 0 });
      }
      debited = r2(debited + amt);
    }

    const creditAmount = r2(num(recRow?.amount));
    if (creditAmount > 0) {
      lines.push({ accountId: recAcc, description: `Venta a crédito ${sale.sale_number}`, debit: creditAmount, credit: 0 });
      debited = r2(debited + creditAmount);
    }

    const remaining = r2(total - debited);
    if (remaining > 0.005) {
      lines.push({ accountId: recAcc, description: `Saldo pendiente ${sale.sale_number}`, debit: remaining, credit: 0 });
    }

    if (netSales > 0) {
      lines.push({ accountId: salesAcc, description: `Venta neta ${sale.sale_number}`, debit: 0, credit: netSales });
    }
    if (tax > 0) {
      lines.push({ accountId: ivaAcc, description: `IVA cobrado ${sale.sale_number}`, debit: 0, credit: tax });
    }
    const iceAcc = map.get('ice_collected');
    if (ice > 0 && iceAcc) {
      lines.push({ accountId: iceAcc, description: `ICE cobrado ${sale.sale_number}`, debit: 0, credit: ice });
    }
    if (cogs > 0 && cogsAcc && invAcc) {
      lines.push({ accountId: cogsAcc, description: `Costo de venta ${sale.sale_number}`, debit: cogs, credit: 0 });
      lines.push({ accountId: invAcc, description: `Salida inventario ${sale.sale_number}`, debit: 0, credit: cogs });
    }

    return this.postEntry(client, {
      companyId,
      branchId: sale.branch_id,
      entryDate: sale.sale_date,
      sourceType: 'sale',
      sourceId: saleId,
      description: `Venta ${sale.sale_number}`,
      userId,
      lines,
      costCenterId: sale.cost_center_id,
    });
  }

  async recordReturn(client: DbClient, companyId: string, returnId: string, userId?: string | null) {
    const ret = (
      await client.query(
        `SELECT r.id, r.return_number, r.refund_amount, r.refund_method, (r.created_at AT TIME ZONE 'America/Guayaquil')::date::text ret_date,
                s.branch_id, s.sale_number, s.total_amount sale_total, s.tax sale_tax
         FROM returns r JOIN sales s ON s.id = r.sale_id
         WHERE r.id = $1 AND r.company_id = $2 AND r.direction = 'customer'`,
        [returnId, companyId],
      )
    ).rows[0];
    if (!ret) return null;

    const map = await this.ensureChart(client, companyId);
    const cashAcc = map.get('cash');
    const bankAcc = map.get('bank');
    const recAcc = map.get('receivables');
    const advAcc = map.get('advances');
    const retAcc = map.get('sales_returns') ?? map.get('sales');
    const ivaAcc = map.get('iva_collected');
    const cogsAcc = map.get('cogs');
    const invAcc = map.get('inventory');
    if (!cashAcc || !bankAcc || !recAcc || !advAcc || !retAcc || !ivaAcc) return null;

    const total = r2(num(ret.refund_amount));
    if (total <= 0) return null;
    const saleTotal = num(ret.sale_total);
    const saleTax = num(ret.sale_tax);
    const taxPart = saleTotal > 0 ? r2((total * saleTax) / saleTotal) : 0;
    const netPart = r2(total - taxPart);

    const creditAccount =
      ret.refund_method === 'cash'
        ? cashAcc
        : ret.refund_method === 'receivable'
          ? recAcc
          : ret.refund_method === 'credit_note' || ret.refund_method === 'exchange'
            ? advAcc
            : bankAcc;

    const lines: EntryLineInput[] = [];
    if (netPart > 0) lines.push({ accountId: retAcc, description: `Devolución ${ret.return_number}`, debit: netPart, credit: 0 });
    if (taxPart > 0) lines.push({ accountId: ivaAcc, description: `Reverso IVA ${ret.return_number}`, debit: taxPart, credit: 0 });
    lines.push({ accountId: creditAccount, description: `Reembolso ${ret.refund_method} ${ret.return_number}`, debit: 0, credit: total });

    const restockCostRow = (
      await client.query(
        `SELECT COALESCE(SUM(ri.quantity * COALESCE(b.unit_cost, 0)), 0)::float cost
         FROM return_items ri JOIN product_batches b ON b.id = ri.batch_id
         WHERE ri.return_id = $1 AND ri.disposition = 'restock'`,
        [returnId],
      )
    ).rows[0];
    const restockCost = r2(num(restockCostRow?.cost));
    if (restockCost > 0 && invAcc && cogsAcc) {
      lines.push({ accountId: invAcc, description: `Reingreso inventario ${ret.return_number}`, debit: restockCost, credit: 0 });
      lines.push({ accountId: cogsAcc, description: `Reverso costo ${ret.return_number}`, debit: 0, credit: restockCost });
    }

    return this.postEntry(client, {
      companyId,
      branchId: ret.branch_id,
      entryDate: ret.ret_date,
      sourceType: 'return',
      sourceId: returnId,
      description: `Devolución ${ret.return_number} (venta ${ret.sale_number})`,
      userId,
      lines,
    });
  }

  async recordExpense(client: DbClient, companyId: string, expenseId: string, userId?: string | null) {
    const exp = (
      await client.query(
        `SELECT id, branch_id, description, amount, iva_amount, date::text exp_date, voided_at, cost_center_id
         FROM expenses WHERE id = $1 AND company_id = $2`,
        [expenseId, companyId],
      )
    ).rows[0];
    if (!exp || exp.voided_at) return null;

    const map = await this.ensureChart(client, companyId);
    const expAcc = map.get('expenses');
    const ivaPaidAcc = map.get('iva_paid');
    const payAcc = map.get('payables');
    if (!expAcc || !ivaPaidAcc || !payAcc) return null;

    const base = r2(num(exp.amount));
    const iva = r2(num(exp.iva_amount));
    const total = r2(base + iva);
    if (total <= 0) return null;

    const lines: EntryLineInput[] = [
      { accountId: expAcc, description: exp.description, debit: base, credit: 0 },
      ...(iva > 0 ? [{ accountId: ivaPaidAcc, description: `IVA gasto: ${exp.description}`, debit: iva, credit: 0 }] : []),
      { accountId: payAcc, description: `Cuenta por pagar gasto`, debit: 0, credit: total },
    ];

    return this.postEntry(client, {
      companyId,
      branchId: exp.branch_id,
      entryDate: exp.exp_date,
      sourceType: 'expense',
      sourceId: expenseId,
      description: `Gasto: ${exp.description}`,
      userId,
      lines,
      costCenterId: exp.cost_center_id,
    });
  }

  async recordPayablePayment(client: DbClient, companyId: string, paymentId: string, userId?: string | null) {
    const row = (
      await client.query(
        `SELECT pp.id, pp.payment_date::text pdate, pp.amount, pp.method, pp.payment_method_id, pp.voided_at, pp.withholding_id, p.document_number, p.supplier_name
         FROM payable_payments pp JOIN payables p ON p.id = pp.payable_id
         WHERE pp.id = $1 AND pp.company_id = $2`,
        [paymentId, companyId],
      )
    ).rows[0];
    if (!row || row.voided_at) return null;

    const map = await this.ensureChart(client, companyId);
    const payAcc = map.get('payables');
    if (row.method === 'withholding') {
      // Retención emitida (D76): baja la deuda con el proveedor y queda como impuesto por pagar al SRI.
      const parts = (
        await client.query(
          `SELECT tax_kind, COALESCE(SUM(amount), 0)::float amount FROM withholding_lines WHERE withholding_id = $1 GROUP BY tax_kind`,
          [row.withholding_id],
        )
      ).rows;
      const ref = row.document_number || row.supplier_name || 'Proveedor';
      const lines: EntryLineInput[] = [];
      let total = 0;
      for (const part of parts) {
        const acc = map.get(part.tax_kind === 'iva' ? 'withholding_iva' : 'withholding_renta');
        const amt = r2(num(part.amount));
        if (!acc || amt <= 0) continue;
        lines.push({ accountId: acc, description: `Retención ${part.tax_kind === 'iva' ? 'IVA' : 'renta'} ${ref}`, debit: 0, credit: amt });
        total = r2(total + amt);
      }
      if (!payAcc || total <= 0) return null;
      lines.unshift({ accountId: payAcc, description: `Retención aplicada a ${ref}`, debit: total, credit: 0 });
      return this.postEntry(client, {
        companyId,
        entryDate: row.pdate,
        sourceType: 'payable_payment',
        sourceId: paymentId,
        description: `Retención emitida a ${ref}`,
        userId,
        lines,
      });
    }
    const outAcc = (await this.methodAccount(client, companyId, row.payment_method_id)) ?? (row.method === 'cash' ? map.get('cash') : map.get('bank'));
    if (!payAcc || !outAcc) return null;

    const amt = r2(num(row.amount));
    if (amt <= 0) return null;

    const ref = row.document_number || row.supplier_name || 'Proveedor';
    return this.postEntry(client, {
      companyId,
      entryDate: row.pdate,
      sourceType: 'payable_payment',
      sourceId: paymentId,
      description: `Pago a ${ref} (${row.method})`,
      userId,
      lines: [
        { accountId: payAcc, description: `Cancelación CxP ${ref}`, debit: amt, credit: 0 },
        { accountId: outAcc, description: `Salida ${row.method}`, debit: 0, credit: amt },
      ],
    });
  }

  async recordReceivablePayment(client: DbClient, companyId: string, paymentId: string, userId?: string | null) {
    const row = (
      await client.query(
        `SELECT rp.id, rp.payment_number, rp.payment_date::text pdate, rp.amount, rp.method, rp.payment_method_id, rp.voided_at, r.document_number,
                cw.renta_amount, cw.iva_amount, cw.document_number withholding_number
         FROM receivable_payments rp JOIN receivables r ON r.id = rp.receivable_id
         LEFT JOIN customer_withholdings cw ON cw.id = rp.customer_withholding_id
         WHERE rp.id = $1 AND rp.company_id = $2`,
        [paymentId, companyId],
      )
    ).rows[0];
    if (!row || row.voided_at || row.method === 'return') return null;

    const map = await this.ensureChart(client, companyId);
    const recAcc = map.get('receivables');
    if (row.method === 'withholding') {
      // Retención que nos hizo el cliente (D76): baja su deuda y queda como crédito tributario.
      const renta = r2(num(row.renta_amount));
      const iva = r2(num(row.iva_amount));
      const rentaAcc = map.get('tax_credit_renta');
      const ivaAcc = map.get('tax_credit_iva');
      if (!recAcc || !rentaAcc || !ivaAcc || renta + iva <= 0) return null;
      const lines: EntryLineInput[] = [];
      if (renta > 0) lines.push({ accountId: rentaAcc, description: `Retención renta ${row.withholding_number}`, debit: renta, credit: 0 });
      if (iva > 0) lines.push({ accountId: ivaAcc, description: `Retención IVA ${row.withholding_number}`, debit: iva, credit: 0 });
      lines.push({ accountId: recAcc, description: `Retención aplicada a ${row.document_number}`, debit: 0, credit: r2(renta + iva) });
      return this.postEntry(client, {
        companyId,
        entryDate: row.pdate,
        sourceType: 'receivable_payment',
        sourceId: paymentId,
        description: `Retención recibida ${row.withholding_number} (${row.document_number})`,
        userId,
        lines,
      });
    }
    const inAcc = (await this.methodAccount(client, companyId, row.payment_method_id)) ?? (row.method === 'cash' ? map.get('cash') : map.get('bank'));
    if (!recAcc || !inAcc) return null;

    const amt = r2(num(row.amount));
    if (amt <= 0) return null;

    return this.postEntry(client, {
      companyId,
      entryDate: row.pdate,
      sourceType: 'receivable_payment',
      sourceId: paymentId,
      description: `Cobro ${row.payment_number} (${row.document_number})`,
      userId,
      lines: [
        { accountId: inAcc, description: `Ingreso ${row.method} ${row.payment_number}`, debit: amt, credit: 0 },
        { accountId: recAcc, description: `Abono CxC ${row.document_number}`, debit: 0, credit: amt },
      ],
    });
  }

  // ─── Compras, importaciones e inventario (D73) ─────────────────────────────

  /** Línea con importe con signo: positivo va al Debe, negativo al Haber. */
  private signed(accountId: string, amount: number, description: string): EntryLineInput {
    const a = r2(amount);
    return a >= 0
      ? { accountId, description, debit: a, credit: 0 }
      : { accountId, description, debit: 0, credit: -a };
  }

  /**
   * Asiento de una cuenta por pagar de compra o importación, sincronizado por diferencia: la primera vez
   * registra la deuda completa; si la deuda cambia (reliquidación) o se anula, registra solo la diferencia.
   *   Debe: Mercadería en tránsito (base) + IVA pagado   ·   Haber: Cuentas por pagar (total)
   * Un gasto de importación registrado después de recibir va a Inventario (lo que está en bodega),
   * Costo de ventas (lo ya vendido) y Tránsito (lo que aún no llega). Los gastos del negocio no pasan por
   * aquí: tienen su propio asiento (`recordExpense`).
   */
  async syncPayable(client: DbClient, companyId: string, payableId: string, userId?: string | null) {
    const p = (
      await client.query(
        `SELECT p.id, p.source_type, p.source_id, p.subtotal, p.tax, p.total, p.status, p.document_number,
                p.document_date::text document_date, COALESCE(p.supplier_name, s.name, 'Proveedor') supplier
         FROM payables p LEFT JOIN suppliers s ON s.id = p.supplier_id
         WHERE p.id = $1 AND p.company_id = $2`,
        [payableId, companyId],
      )
    ).rows[0];
    if (!p || p.source_type === 'expense') return null;

    const map = await this.ensureChart(client, companyId);
    const payAcc = map.get('payables');
    const ivaAcc = map.get('iva_paid');
    const transitAcc = map.get('inventory_transit');
    const invAcc = map.get('inventory');
    const cogsAcc = map.get('cogs');
    if (!payAcc || !ivaAcc || !transitAcc || !invAcc || !cogsAcc) return null;

    const isVoid = p.status === 'void';
    const targetTotal = isVoid ? 0 : r2(num(p.total));
    const targetTax = isVoid ? 0 : r2(num(p.tax));
    const posted = (
      await client.query(
        `SELECT COALESCE(SUM(CASE WHEN l.account_id = $3 THEN l.credit - l.debit ELSE 0 END), 0)::float total,
                COALESCE(SUM(CASE WHEN l.account_id = $4 THEN l.debit - l.credit ELSE 0 END), 0)::float tax,
                COUNT(DISTINCT je.id)::int entries
         FROM journal_entries je JOIN journal_entry_lines l ON l.entry_id = je.id
         WHERE je.company_id = $1 AND je.ref_type = 'payable' AND je.ref_id = $2`,
        [companyId, payableId, payAcc, ivaAcc],
      )
    ).rows[0];
    const dTotal = r2(targetTotal - num(posted.total));
    const dTax = r2(targetTax - num(posted.tax));
    const dBase = r2(dTotal - dTax);
    if (Math.abs(dTotal) < 0.005 && Math.abs(dTax) < 0.005) return null;

    const labels: Record<string, string> = {
      purchase: 'Compra nacional',
      import: 'Factura proveedor del exterior',
      import_cost: 'Gasto de importación',
      import_customs: 'Liquidación aduanera y fletes',
      purchase_settlement: 'Liquidación de compra',
    };
    const what = `${labels[p.source_type] ?? 'Cuenta por pagar'}${p.document_number ? ` ${p.document_number}` : ''} · ${p.supplier}`;

    let baseLines: EntryLineInput[] = [this.signed(transitAcc, dBase, `Mercadería en tránsito · ${what}`)];
    if (p.source_type === 'purchase_settlement') {
      // Liquidación de compra (D76): a gasto o directo a inventario (no pasa por una recepción de bodega).
      const st = (await client.query(`SELECT kind FROM purchase_settlements WHERE id = $1`, [p.source_id])).rows[0];
      const expAcc = map.get('expenses');
      const target = st?.kind === 'inventory' ? invAcc : expAcc;
      if (target) baseLines = [this.signed(target, dBase, `${st?.kind === 'inventory' ? 'Mercadería' : 'Gasto'} · ${what}`)];
    }
    if (p.source_type === 'import_cost') {
      const c = (
        await client.query(
          `SELECT amount, after_receipt, sold_share, in_transit_share FROM import_costs WHERE id = $1`,
          [p.source_id],
        )
      ).rows[0];
      if (c?.after_receipt) {
        const amount = num(c.amount) || 1;
        const sold = Math.min(num(c.sold_share), amount);
        const pending = Math.min(num(c.in_transit_share), amount - sold);
        const toCogs = r2((dBase * sold) / amount);
        const toTransit = r2((dBase * pending) / amount);
        baseLines = [
          this.signed(invAcc, r2(dBase - toCogs - toTransit), `Mayor costo de lo recibido · ${what}`),
          this.signed(cogsAcc, toCogs, `Mayor costo de lo ya vendido · ${what}`),
          this.signed(transitAcc, toTransit, `Mayor costo de lo que aún no llega · ${what}`),
        ];
      }
    }

    const prefix = posted.entries ? (isVoid ? 'Anulación: ' : 'Ajuste: ') : '';
    return this.postEntry(client, {
      companyId,
      entryDate: posted.entries ? todayEc() : p.document_date,
      sourceType: 'payable_sync',
      sourceId: null,
      description: `${prefix}${what}`,
      userId,
      refType: 'payable',
      refId: payableId,
      lines: [
        ...baseLines,
        this.signed(ivaAcc, dTax, `IVA pagado · ${what}`),
        this.signed(payAcc, -dTotal, `Cuenta por pagar · ${what}`),
      ],
    });
  }

  /** `syncPayable` buscando la deuda por su documento de origen. */
  async syncPayableBySource(
    client: DbClient,
    companyId: string,
    sourceType: string,
    sourceId: string,
    userId?: string | null,
  ) {
    const row = (
      await client.query(
        `SELECT id FROM payables WHERE company_id = $1 AND source_type = $2 AND source_id = $3`,
        [companyId, sourceType, sourceId],
      )
    ).rows[0];
    return row ? this.syncPayable(client, companyId, String(row.id), userId) : null;
  }

  /**
   * Recepción cerrada de una compra o importación: la mercadería pasa de tránsito a Inventario.
   *   Debe: Inventario   ·   Haber: Mercadería en tránsito y compras por liquidar
   * Se valora con el costo con que entró al lote. En importaciones, lo que gastos registrados DESPUÉS de esta
   * recepción sumaron al lote se descuenta, porque ese mayor costo ya tiene su propio asiento.
   */
  async recordReceipt(client: DbClient, companyId: string, receiptId: string, userId?: string | null) {
    const r = (
      await client.query(
        `SELECT id, receipt_number, source_type, source_id, COALESCE(closed_at, updated_at) closed_at,
                (COALESCE(closed_at, updated_at) AT TIME ZONE 'America/Guayaquil')::date::text rdate
         FROM goods_receipts WHERE id = $1 AND company_id = $2 AND status = 'closed'`,
        [receiptId, companyId],
      )
    ).rows[0];
    if (!r || !['purchase_order', 'import', 'manual'].includes(r.source_type)) return null;

    const map = await this.ensureChart(client, companyId);
    const invAcc = map.get('inventory');
    const transitAcc = map.get('inventory_transit');
    if (!invAcc || !transitAcc) return null;

    const value = r2(
      num(
        (
          await client.query(
            `SELECT COALESCE(SUM(sm.quantity_change * GREATEST(COALESCE(b.unit_cost, 0) - COALESCE(later.per_unit, 0), 0)), 0)::float v
             FROM stock_movements sm
             JOIN product_batches b ON b.id = sm.batch_id
             LEFT JOIN LATERAL (
               SELECT CASE WHEN COALESCE(ii.expected_quantity, 0) > 0 AND tot.amount > 0
                           THEN ii.post_receipt_amount * (aft.amount / tot.amount) / ii.expected_quantity ELSE 0 END per_unit
               FROM import_items ii
               CROSS JOIN LATERAL (SELECT COALESCE(SUM(amount), 0) amount FROM import_costs WHERE import_id = ii.import_id AND after_receipt) tot
               CROSS JOIN LATERAL (SELECT COALESCE(SUM(amount), 0) amount FROM import_costs WHERE import_id = ii.import_id AND after_receipt AND created_at > $2) aft
               WHERE $3 = 'import' AND ii.import_id = b.import_id AND ii.product_id = b.product_id
               LIMIT 1
             ) later ON true
             WHERE sm.reference_id = $1 AND sm.movement_type = 'purchase'`,
            [receiptId, r.closed_at, r.source_type],
          )
        ).rows[0]?.v,
      ),
    );
    if (value <= 0) return null;

    const origin = r.source_type === 'import' ? 'importación' : r.source_type === 'manual' ? 'ingreso manual' : 'compra';
    return this.postEntry(client, {
      companyId,
      entryDate: r.rdate,
      sourceType: 'goods_receipt',
      sourceId: receiptId,
      description: `Recepción ${r.receipt_number} (${origin}) a bodega`,
      userId,
      lines: [
        { accountId: invAcc, description: `Ingreso a inventario ${r.receipt_number}`, debit: value, credit: 0 },
        { accountId: transitAcc, description: `Sale de tránsito ${r.receipt_number}`, debit: 0, credit: value },
      ],
    });
  }

  /**
   * Movimiento de inventario que cambia su valor sin venta ni compra.
   *   opening   → saldo inicial: contra Patrimonio.
   *   count     → conteo físico: sobrante a Otros ingresos, faltante a Pérdidas.
   *   adjust    → ajuste manual: igual que el conteo.
   *   write_off → baja por daño o pérdida: a Pérdidas.
   *   sample    → muestra comercial: a Gastos operacionales.
   */
  async recordStockMovement(
    client: DbClient,
    companyId: string,
    movementId: string,
    kind: 'opening' | 'count' | 'adjust' | 'write_off' | 'sample',
    userId?: string | null,
  ) {
    const m = (
      await client.query(
        `SELECT sm.id, sm.quantity_change::float qty, COALESCE(b.unit_cost, 0)::float unit_cost, p.name product,
                (sm.created_at AT TIME ZONE 'America/Guayaquil')::date::text mdate, w.branch_id
         FROM stock_movements sm
         JOIN product_batches b ON b.id = sm.batch_id
         JOIN products p ON p.id = b.product_id
         JOIN inventory i ON i.id = sm.inventory_id
         JOIN warehouses w ON w.id = i.warehouse_id
         WHERE sm.id = $1 AND w.company_id = $2`,
        [movementId, companyId],
      )
    ).rows[0];
    if (!m) return null;
    const value = r2(m.qty * m.unit_cost);
    if (Math.abs(value) < 0.005) return null;

    const map = await this.ensureChart(client, companyId);
    const invAcc = map.get('inventory');
    const counterKey =
      kind === 'opening'
        ? 'equity_capital'
        : kind === 'sample'
          ? 'expenses'
          : kind === 'write_off' || value < 0
            ? 'inventory_loss'
            : 'inventory_gain';
    const counterAcc = map.get(counterKey);
    if (!invAcc || !counterAcc) return null;

    const labels = {
      opening: 'Saldo inicial de inventario',
      count: value > 0 ? 'Sobrante en conteo físico' : 'Faltante en conteo físico',
      adjust: value > 0 ? 'Ajuste de inventario: sobrante' : 'Ajuste de inventario: faltante',
      write_off: 'Baja de inventario por daño o pérdida',
      sample: 'Muestra comercial',
    };
    const what = `${labels[kind]} · ${m.qty} × ${m.product}`;
    return this.postEntry(client, {
      companyId,
      branchId: m.branch_id ?? null,
      entryDate: m.mdate,
      sourceType: 'stock_movement',
      sourceId: movementId,
      description: what,
      userId,
      lines: [this.signed(invAcc, value, what), this.signed(counterAcc, -value, what)],
    });
  }

  /**
   * Resolución de cuarentena. Liberar no cambia el valor (solo cambia de bodega).
   *   write_off → Debe Pérdidas de inventario       · Haber Inventario
   *   return    → Debe Devoluciones a proveedores   · Haber Inventario (a cobrar o descontar al proveedor)
   */
  async recordQuarantine(client: DbClient, companyId: string, resolutionId: string, userId?: string | null) {
    const q = (
      await client.query(
        `SELECT qr.id, qr.action, qr.quantity::float qty, COALESCE(qr.unit_cost, b.unit_cost, 0)::float unit_cost, qr.document,
                (qr.created_at AT TIME ZONE 'America/Guayaquil')::date::text qdate, p.name product, s.name supplier
         FROM quarantine_resolutions qr
         JOIN product_batches b ON b.id = qr.batch_id
         JOIN products p ON p.id = qr.product_id
         LEFT JOIN suppliers s ON s.id = qr.supplier_id
         WHERE qr.id = $1 AND qr.company_id = $2`,
        [resolutionId, companyId],
      )
    ).rows[0];
    if (!q || (q.action !== 'write_off' && q.action !== 'return')) return null;
    const value = r2(q.qty * q.unit_cost);
    if (value <= 0) return null;

    const map = await this.ensureChart(client, companyId);
    const invAcc = map.get('inventory');
    const counterAcc = map.get(q.action === 'return' ? 'supplier_returns' : 'inventory_loss');
    if (!invAcc || !counterAcc) return null;

    const what =
      q.action === 'return'
        ? `Devolución al proveedor${q.supplier ? ` ${q.supplier}` : ''} · ${q.qty} × ${q.product}${q.document ? ` · Doc. ${q.document}` : ''}`
        : `Baja desde cuarentena · ${q.qty} × ${q.product}${q.document ? ` · Acta ${q.document}` : ''}`;
    return this.postEntry(client, {
      companyId,
      entryDate: q.qdate,
      sourceType: 'quarantine_resolution',
      sourceId: resolutionId,
      description: what,
      userId,
      lines: [
        { accountId: counterAcc, description: what, debit: value, credit: 0 },
        { accountId: invAcc, description: what, debit: 0, credit: value },
      ],
    });
  }

  /**
   * Nota de débito al cliente (D76): un cargo adicional sobre una factura (interés, flete, recargo).
   *   Debe: Cuentas por cobrar   ·   Haber: Otros ingresos + IVA cobrado
   */
  async recordDebitNote(client: DbClient, companyId: string, debitNoteId: string, userId?: string | null) {
    const d = (
      await client.query(
        `SELECT dn.id, dn.branch_id, dn.issue_date::text issue_date, dn.subtotal, dn.tax, dn.total, dn.status, s.sale_number,
                COALESCE(NULLIF(c.business_name, ''), c.name) customer
         FROM debit_notes dn JOIN sales s ON s.id = dn.sale_id JOIN customers c ON c.id = dn.customer_id
         WHERE dn.id = $1 AND dn.company_id = $2`,
        [debitNoteId, companyId],
      )
    ).rows[0];
    if (!d || d.status === 'void') return null;
    const map = await this.ensureChart(client, companyId);
    const recAcc = map.get('receivables');
    const incAcc = map.get('other_income');
    const ivaAcc = map.get('iva_collected');
    if (!recAcc || !incAcc || !ivaAcc) return null;
    const subtotal = r2(num(d.subtotal));
    const tax = r2(num(d.tax));
    const what = `Nota de débito sobre ${d.sale_number} · ${d.customer}`;
    const lines: EntryLineInput[] = [
      { accountId: recAcc, description: what, debit: r2(subtotal + tax), credit: 0 },
      { accountId: incAcc, description: what, debit: 0, credit: subtotal },
    ];
    if (tax > 0) lines.push({ accountId: ivaAcc, description: `IVA · ${what}`, debit: 0, credit: tax });
    return this.postEntry(client, {
      companyId,
      branchId: d.branch_id,
      entryDate: d.issue_date,
      sourceType: 'debit_note',
      sourceId: debitNoteId,
      description: what,
      userId,
      lines,
    });
  }

  /** Genera un contra-asiento exacto cuando se anula una venta, gasto, cobro o pago. */
  async reverseSource(
    client: DbClient,
    companyId: string,
    sourceType: string,
    sourceId: string,
    userId?: string | null,
    reason?: string,
  ) {
    const orig = (
      await client.query(
        `SELECT id, branch_id, entry_number, description, status FROM journal_entries
         WHERE company_id = $1 AND source_type = $2 AND source_id = $3`,
        [companyId, sourceType, sourceId],
      )
    ).rows[0];
    if (!orig || orig.status === 'reversed') return null;

    const origLines = (
      await client.query(
        `SELECT account_id, description, debit, credit, cost_center_id FROM journal_entry_lines WHERE entry_id = $1 ORDER BY line_order`,
        [orig.id],
      )
    ).rows;
    if (!origLines.length) return null;

    const revId = await this.postEntry(client, {
      companyId,
      branchId: orig.branch_id,
      entryDate: todayEc(),
      sourceType: `${sourceType}_void`,
      sourceId,
      description: `Reverso ${orig.entry_number}${reason ? `: ${reason}` : ''}`,
      userId,
      lines: origLines.map((l) => ({
        accountId: l.account_id,
        description: `Reverso: ${l.description ?? ''}`.trim(),
        debit: num(l.credit),
        credit: num(l.debit),
        costCenterId: l.cost_center_id ?? null,
      })),
    });
    if (revId) {
      await client.query(`UPDATE journal_entries SET status = 'reversed' WHERE id = $1`, [orig.id]);
      await client.query(`UPDATE journal_entries SET reversed_entry_id = $2 WHERE id = $1`, [revId, orig.id]);
    }
    return revId;
  }

  // ─── Consultas y administración ────────────────────────────────────────────

  async accounts(companyId: string) {
    const client = await this.db.getPool().connect();
    try {
      await this.ensureChart(client, companyId);
    } finally {
      client.release();
    }
    const rows = (
      await this.db.query(
        `SELECT a.id, a.code, a.name, a.account_type, a.normal_side, a.parent_code, a.is_group, a.system_key, a.is_active,
                COALESCE(SUM(l.debit), 0)::float total_debit,
                COALESCE(SUM(l.credit), 0)::float total_credit
         FROM accounting_accounts a
         LEFT JOIN journal_entry_lines l ON l.account_id = a.id AND l.company_id = a.company_id
         WHERE a.company_id = $1
         GROUP BY a.id
         ORDER BY a.code`,
        [companyId],
      )
    ).rows;
    return {
      accounts: rows.map((r) => {
        const balance = r.normal_side === 'debit' ? r2(r.total_debit - r.total_credit) : r2(r.total_credit - r.total_debit);
        return { ...r, total_debit: r2(r.total_debit), total_credit: r2(r.total_credit), balance };
      }),
      system_keys: SYSTEM_KEYS,
    };
  }

  async saveAccount(companyId: string, id: string | null, body: any) {
    const code = String(body?.code ?? '').trim().slice(0, 32);
    const name = String(body?.name ?? '').trim().slice(0, 160);
    const type = String(body?.account_type ?? '');
    const side = String(body?.normal_side ?? '');
    const parent = String(body?.parent_code ?? '').trim().slice(0, 32) || null;
    const isGroup = body?.is_group === true;
    const systemKey = body?.system_key ? String(body.system_key).trim() : null;
    const isActive = body?.is_active !== false;

    if (!/^[0-9A-Za-z.-]{1,32}$/.test(code) || name.length < 2) {
      throw new BadRequestException('Código y nombre de cuenta obligatorios.');
    }
    if (!['asset', 'liability', 'equity', 'income', 'cost', 'expense'].includes(type)) {
      throw new BadRequestException('Tipo de cuenta no válido.');
    }
    if (!['debit', 'credit'].includes(side)) {
      throw new BadRequestException('Naturaleza debe ser deudora o acreedora.');
    }
    if (systemKey && !SYSTEM_KEYS[systemKey]) {
      throw new BadRequestException('Clave de automatización no válida.');
    }
    if (systemKey && isGroup) {
      throw new BadRequestException('Una cuenta de agrupación no puede recibir asientos automáticos.');
    }

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      if (systemKey) {
        await client.query(
          `UPDATE accounting_accounts SET system_key = NULL WHERE company_id = $1 AND system_key = $2 AND ($3::uuid IS NULL OR id <> $3)`,
          [companyId, systemKey, id],
        );
      }
      let res;
      if (!id) {
        res = await client.query(
          `INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code, is_group, system_key, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [companyId, code, name, type, side, parent, isGroup, systemKey, isActive],
        );
      } else {
        if (!UUID.test(id)) throw new BadRequestException('ID de cuenta no válido.');
        res = await client.query(
          `UPDATE accounting_accounts SET code = $3, name = $4, account_type = $5, normal_side = $6, parent_code = $7, is_group = $8, system_key = $9, is_active = $10, updated_at = now()
           WHERE id = $1 AND company_id = $2 RETURNING id`,
          [id, companyId, code, name, type, side, parent, isGroup, systemKey, isActive],
        );
        if (!res.rowCount) throw new NotFoundException('Cuenta no encontrada.');
      }
      await client.query('COMMIT');
      return res.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('Ya existe una cuenta con ese código.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async journal(companyId: string, q: any) {
    const today = todayEc();
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${today.slice(0, 8)}01`;
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : today;
    const params: unknown[] = [companyId, from, to];
    const where = ['e.company_id = $1', 'e.entry_date BETWEEN $2::date AND $3::date'];
    if (q?.source_type) {
      params.push(String(q.source_type));
      where.push(`e.source_type = $${params.length}`);
    }
    const entries = (
      await this.db.query(
        `SELECT e.id, e.entry_number, e.entry_date::text entry_date, e.source_type, e.source_id, e.description, e.status,
                e.total_debit::float total_debit, e.total_credit::float total_credit, e.created_at, e.original_date::text original_date, u.full_name created_by_name
         FROM journal_entries e LEFT JOIN users u ON u.id = e.created_by
         WHERE ${where.join(' AND ')}
         ORDER BY e.entry_date DESC, e.entry_number DESC LIMIT 200`,
        params,
      )
    ).rows;

    const ids = entries.map((e) => e.id);
    const linesByEntry = new Map<string, any[]>();
    if (ids.length) {
      const lines = (
        await this.db.query(
          `SELECT l.entry_id, l.account_id, a.code account_code, a.name account_name, l.description, l.debit::float debit, l.credit::float credit,
                  cc.code cost_center_code
           FROM journal_entry_lines l JOIN accounting_accounts a ON a.id = l.account_id LEFT JOIN cost_centers cc ON cc.id = l.cost_center_id
           WHERE l.company_id = $1 AND l.entry_id = ANY($2::uuid[])
           ORDER BY l.line_order`,
          [companyId, ids],
        )
      ).rows;
      for (const l of lines) {
        const list = linesByEntry.get(l.entry_id) ?? [];
        list.push(l);
        linesByEntry.set(l.entry_id, list);
      }
    }

    return {
      period: { from, to },
      entries: entries.map((e) => ({ ...e, lines: linesByEntry.get(e.id) ?? [] })),
    };
  }

  async createManualEntry(companyId: string, userId: string, body: any) {
    const entryDate = DATE.test(String(body?.entry_date ?? '')) ? String(body.entry_date) : todayEc();
    const description = String(body?.description ?? '').trim();
    if (description.length < 3) throw new BadRequestException('Describe el motivo del asiento.');
    const rawLines: any[] = Array.isArray(body?.lines) ? body.lines : [];
    if (rawLines.length < 2) throw new BadRequestException('Un asiento necesita al menos dos líneas.');

    const lines: EntryLineInput[] = rawLines.map((l) => {
      if (!UUID.test(String(l?.account_id ?? ''))) throw new BadRequestException('Cuenta contable no válida.');
      const debit = r2(num(l?.debit));
      const credit = r2(num(l?.credit));
      if (debit < 0 || credit < 0 || (debit > 0 && credit > 0)) {
        throw new BadRequestException('Cada línea debe tener monto solo en Debe o solo en Haber.');
      }
      const cc = l?.cost_center_id && UUID.test(String(l.cost_center_id)) ? String(l.cost_center_id) : null;
      return { accountId: String(l.account_id), description: l?.description ? String(l.description) : null, debit, credit, costCenterId: cc };
    });

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const accountIds = [...new Set(lines.map((l) => l.accountId))];
      const valid = await client.query(
        `SELECT id, is_group FROM accounting_accounts WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_active`,
        [companyId, accountIds],
      );
      if (valid.rowCount !== accountIds.length) throw new BadRequestException('Alguna cuenta no pertenece a la empresa o está inactiva.');
      if (valid.rows.some((r) => r.is_group)) throw new BadRequestException('No puedes imputar movimientos a cuentas de agrupación.');
      const ccIds = [...new Set(lines.map((l) => l.costCenterId).filter(Boolean))] as string[];
      if (ccIds.length) {
        const okCc = await client.query(`SELECT id FROM cost_centers WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_active`, [companyId, ccIds]);
        if (okCc.rowCount !== ccIds.length) throw new BadRequestException('Algún centro de costo no existe o está inactivo.');
      }

      const id = await this.postEntry(client, {
        companyId,
        entryDate,
        sourceType: 'manual',
        description,
        userId,
        lines,
      });
      await client.query('COMMIT');
      return { id };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async reverseEntry(companyId: string, userId: string, id: string, body: any) {
    if (!UUID.test(id)) throw new BadRequestException('Asiento no válido.');
    const reason = String(body?.reason ?? '').trim().slice(0, 200);
    if (reason.length < 3) throw new BadRequestException('Indica el motivo del reverso.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const orig = (
        await client.query(`SELECT id, branch_id, entry_number, status FROM journal_entries WHERE id = $1 AND company_id = $2 FOR UPDATE`, [
          id,
          companyId,
        ])
      ).rows[0];
      if (!orig) throw new NotFoundException('Asiento no encontrado.');
      if (orig.status === 'reversed') throw new ConflictException('Ese asiento ya fue reversado.');
      const origLines = (
        await client.query(`SELECT account_id, description, debit, credit, cost_center_id FROM journal_entry_lines WHERE entry_id = $1 ORDER BY line_order`, [id])
      ).rows;
      const revId = await this.postEntry(client, {
        companyId,
        branchId: orig.branch_id,
        entryDate: todayEc(),
        sourceType: 'manual_void',
        description: `Reverso ${orig.entry_number}: ${reason}`,
        userId,
        lines: origLines.map((l) => ({
          accountId: l.account_id,
          description: `Reverso: ${l.description ?? ''}`.trim(),
          debit: num(l.credit),
          credit: num(l.debit),
          costCenterId: l.cost_center_id ?? null,
        })),
      });
      await client.query(`UPDATE journal_entries SET status = 'reversed' WHERE id = $1`, [id]);
      if (revId) await client.query(`UPDATE journal_entries SET reversed_entry_id = $2 WHERE id = $1`, [revId, id]);
      await client.query('COMMIT');
      return { id: revId };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async ledger(companyId: string, q: any) {
    if (!UUID.test(String(q?.account_id ?? ''))) throw new BadRequestException('Elige una cuenta contable.');
    const accountId = String(q.account_id);
    const today = todayEc();
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${today.slice(0, 8)}01`;
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : today;

    const acc = (
      await this.db.query(`SELECT id, code, name, account_type, normal_side FROM accounting_accounts WHERE id = $1 AND company_id = $2`, [
        accountId,
        companyId,
      ])
    ).rows[0];
    if (!acc) throw new NotFoundException('Cuenta no encontrada.');

    const prior = (
      await this.db.query(
        `SELECT COALESCE(SUM(l.debit), 0)::float d, COALESCE(SUM(l.credit), 0)::float c
         FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.company_id = $1 AND l.account_id = $2 AND e.entry_date < $3::date`,
        [companyId, accountId, from],
      )
    ).rows[0];
    const opening = acc.normal_side === 'debit' ? r2(prior.d - prior.c) : r2(prior.c - prior.d);

    const moves = (
      await this.db.query(
        `SELECT e.id entry_id, e.entry_number, e.entry_date::text entry_date, e.description entry_description,
                l.description, l.debit::float debit, l.credit::float credit
         FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.company_id = $1 AND l.account_id = $2 AND e.entry_date BETWEEN $3::date AND $4::date
         ORDER BY e.entry_date, e.entry_number, l.line_order`,
        [companyId, accountId, from, to],
      )
    ).rows;

    let running = opening;
    const items = moves.map((m) => {
      running = acc.normal_side === 'debit' ? r2(running + m.debit - m.credit) : r2(running + m.credit - m.debit);
      return { ...m, balance: running };
    });

    return { account: acc, period: { from, to }, opening_balance: opening, closing_balance: running, items };
  }

  async trialBalance(companyId: string, q: any) {
    const today = todayEc();
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${today.slice(0, 8)}01`;
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : today;

    const rows = (
      await this.db.query(
        `SELECT a.id, a.code, a.name, a.account_type, a.normal_side,
                COALESCE(SUM(l.debit) FILTER (WHERE e.entry_date BETWEEN $2::date AND $3::date), 0)::float period_debit,
                COALESCE(SUM(l.credit) FILTER (WHERE e.entry_date BETWEEN $2::date AND $3::date), 0)::float period_credit,
                COALESCE(SUM(l.debit) FILTER (WHERE e.entry_date <= $3::date), 0)::float cum_debit,
                COALESCE(SUM(l.credit) FILTER (WHERE e.entry_date <= $3::date), 0)::float cum_credit
         FROM accounting_accounts a
         LEFT JOIN journal_entry_lines l ON l.account_id = a.id AND l.company_id = a.company_id
         LEFT JOIN journal_entries e ON e.id = l.entry_id
         WHERE a.company_id = $1 AND NOT a.is_group
         GROUP BY a.id
         HAVING COALESCE(SUM(l.debit), 0) > 0 OR COALESCE(SUM(l.credit), 0) > 0
         ORDER BY a.code`,
        [companyId, from, to],
      )
    ).rows.map((r) => {
      const balance = r.normal_side === 'debit' ? r2(r.cum_debit - r.cum_credit) : r2(r.cum_credit - r.cum_debit);
      const periodNet = r.normal_side === 'debit' ? r2(r.period_debit - r.period_credit) : r2(r.period_credit - r.period_debit);
      return { ...r, balance, period_net: periodNet };
    });

    const sumBy = (types: string[], field: 'period_net' | 'balance') =>
      r2(rows.filter((r) => types.includes(r.account_type)).reduce((s, r) => s + r[field], 0));

    const income = sumBy(['income'], 'period_net');
    const costs = sumBy(['cost', 'expense'], 'period_net');
    return {
      period: { from, to },
      rows,
      totals: {
        period_debit: r2(rows.reduce((s, r) => s + r.period_debit, 0)),
        period_credit: r2(rows.reduce((s, r) => s + r.period_credit, 0)),
        cum_debit: r2(rows.reduce((s, r) => s + r.cum_debit, 0)),
        cum_credit: r2(rows.reduce((s, r) => s + r.cum_credit, 0)),
      },
      summary: {
        assets: sumBy(['asset'], 'balance'),
        liabilities: sumBy(['liability'], 'balance'),
        equity: sumBy(['equity'], 'balance'),
        income,
        costs_and_expenses: costs,
        net_profit: r2(income - costs),
      },
    };
  }

  /** Contabiliza movimientos históricos que aún no tienen asiento (seguro e idempotente). */
  async backfill(companyId: string, userId: string) {
    const client = await this.db.getPool().connect();
    let created = 0;
    try {
      await client.query('BEGIN');
      await this.ensureChart(client, companyId);

      const sales = (
        await client.query(
          `SELECT s.id FROM sales s WHERE s.company_id = $1 AND s.status = 'completed'
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'sale' AND je.source_id = s.id)
           ORDER BY s.sale_date, s.created_at LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const s of sales) {
        if (await this.recordSale(client, companyId, s.id, userId)) created++;
      }

      const returns = (
        await client.query(
          `SELECT r.id FROM returns r WHERE r.company_id = $1 AND r.direction = 'customer'
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'return' AND je.source_id = r.id)
           ORDER BY r.created_at LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const r of returns) {
        if (await this.recordReturn(client, companyId, r.id, userId)) created++;
      }

      const expenses = (
        await client.query(
          `SELECT e.id FROM expenses e WHERE e.company_id = $1 AND e.voided_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'expense' AND je.source_id = e.id)
           ORDER BY e.date LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const e of expenses) {
        if (await this.recordExpense(client, companyId, e.id, userId)) created++;
      }

      const payPayments = (
        await client.query(
          `SELECT pp.id FROM payable_payments pp WHERE pp.company_id = $1 AND pp.voided_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'payable_payment' AND je.source_id = pp.id)
           ORDER BY pp.payment_date LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const pp of payPayments) {
        if (await this.recordPayablePayment(client, companyId, pp.id, userId)) created++;
      }

      const recPayments = (
        await client.query(
          `SELECT rp.id FROM receivable_payments rp WHERE rp.company_id = $1 AND rp.voided_at IS NULL AND rp.method <> 'return'
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'receivable_payment' AND je.source_id = rp.id)
           ORDER BY rp.payment_date LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const rp of recPayments) {
        if (await this.recordReceivablePayment(client, companyId, rp.id, userId)) created++;
      }

      // ─── Compras, importaciones e inventario (D73) ───
      // Liquidación aduanera de importaciones que aún no llegan a bodega. Las ya recibidas no generan deuda
      // nueva (sus tributos se pagaron antes de este módulo): esa diferencia queda en Mercadería en tránsito
      // para que el contador la cierre con un asiento manual.
      const pendingImports = (
        await client.query(
          `SELECT i.id FROM imports i WHERE i.company_id = $1 AND i.status IN ('PENDING', 'IN_TRANSIT', 'CUSTOMS')
             AND NOT EXISTS (SELECT 1 FROM payables p WHERE p.source_type = 'import_customs' AND p.source_id = i.id)
           LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const i of pendingImports) {
        await upsertImportCustomsPayable(client, companyId, i.id, userId);
      }

      const payables = (
        await client.query(
          `SELECT p.id FROM payables p WHERE p.company_id = $1 AND p.source_type <> 'expense'
           ORDER BY p.document_date, p.created_at LIMIT 1000`,
          [companyId],
        )
      ).rows;
      for (const p of payables) {
        if (await this.syncPayable(client, companyId, p.id, userId)) created++;
      }

      const receipts = (
        await client.query(
          `SELECT g.id FROM goods_receipts g WHERE g.company_id = $1 AND g.status = 'closed' AND g.source_type IN ('purchase_order', 'import', 'manual')
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'goods_receipt' AND je.source_id = g.id)
           ORDER BY g.closed_at LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const g of receipts) {
        if (await this.recordReceipt(client, companyId, g.id, userId)) created++;
      }

      // Movimientos de inventario con valor, reconocidos por su tipo y la nota que deja cada pantalla.
      const movements = (
        await client.query(
          `SELECT sm.id,
                  CASE WHEN sm.notes LIKE 'Saldo inicial%' THEN 'opening'
                       WHEN sm.notes LIKE 'Conteo físico%' THEN 'count'
                       WHEN sm.movement_type = 'sample' THEN 'sample'
                       WHEN sm.movement_type = 'write_off' THEN 'write_off'
                       ELSE 'adjust' END kind
           FROM stock_movements sm
           JOIN inventory i ON i.id = sm.inventory_id JOIN warehouses w ON w.id = i.warehouse_id
           WHERE w.company_id = $1
             AND (sm.notes LIKE 'Saldo inicial%' OR sm.notes LIKE 'Conteo físico%' OR sm.notes LIKE 'Ajuste: %'
                  OR sm.notes LIKE 'Baja por daño o pérdida%' OR sm.notes LIKE 'Muestra comercial%')
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'stock_movement' AND je.source_id = sm.id)
           ORDER BY sm.created_at LIMIT 1000`,
          [companyId],
        )
      ).rows;
      for (const m of movements) {
        if (await this.recordStockMovement(client, companyId, m.id, m.kind, userId)) created++;
      }

      const quarantine = (
        await client.query(
          `SELECT q.id FROM quarantine_resolutions q WHERE q.company_id = $1 AND q.action IN ('write_off', 'return')
             AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.company_id = $1 AND je.source_type = 'quarantine_resolution' AND je.source_id = q.id)
           ORDER BY q.created_at LIMIT 500`,
          [companyId],
        )
      ).rows;
      for (const q of quarantine) {
        if (await this.recordQuarantine(client, companyId, q.id, userId)) created++;
      }

      await client.query('COMMIT');
      return { created };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
