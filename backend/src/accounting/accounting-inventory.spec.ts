import { AccountingService } from './accounting.service';

/** Base falsa: responde lo mínimo que usan los asientos de compras, importaciones e inventario (D73). */
function fakeDb(data: { payable?: any; posted?: { total: number; tax: number; entries: number }; importCost?: any; movement?: any }) {
  const lines: Array<{ account: string; debit: number; credit: number }> = [];
  const entries: Array<{ source_type: string; ref_type: string | null }> = [];
  const accounts = [
    'cash', 'bank', 'receivables', 'supplier_returns', 'inventory', 'inventory_transit', 'iva_paid', 'payables',
    'iva_collected', 'advances', 'equity_capital', 'sales', 'sales_returns', 'inventory_gain', 'cogs', 'expenses', 'inventory_loss',
  ].map((k) => ({ id: `acc-${k}`, system_key: k }));
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounting_accounts')) return { rows: accounts, rowCount: accounts.length };
      if (sql.includes('FROM payables p LEFT JOIN suppliers')) return { rows: data.payable ? [data.payable] : [], rowCount: 1 };
      if (sql.includes("je.ref_type = 'payable'")) {
        return { rows: [data.posted ?? { total: 0, tax: 0, entries: 0 }], rowCount: 1 };
      }
      if (sql.includes('FROM import_costs WHERE id')) return { rows: data.importCost ? [data.importCost] : [], rowCount: 1 };
      if (sql.includes('FROM stock_movements sm') && sql.includes('JOIN products')) return { rows: data.movement ? [data.movement] : [], rowCount: 1 };
      if (sql.includes('FROM journal_entries WHERE company_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('INSERT INTO accounting_entry_sequences')) return { rows: [{ last_sequence: 7 }], rowCount: 1 };
      if (sql.includes('INSERT INTO journal_entries')) {
        entries.push({ source_type: String(params?.[4]), ref_type: (params?.[10] as string) ?? null });
        return { rows: [{ id: `entry-${entries.length}` }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO journal_entry_lines')) {
        lines.push({ account: String(params?.[2]).replace('acc-', ''), debit: Number(params?.[5]), credit: Number(params?.[6]) });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }),
  };
  const byAccount = () =>
    Object.fromEntries(lines.map((l) => [l.account, Math.round((l.debit - l.credit) * 100) / 100]));
  const balanced = () => {
    const d = lines.reduce((s, l) => s + l.debit, 0);
    const c = lines.reduce((s, l) => s + l.credit, 0);
    return Math.abs(d - c) < 0.001;
  };
  return { client, lines, entries, byAccount, balanced };
}

const payable = (over: Partial<Record<string, unknown>>) => ({
  id: 'pay-1', source_type: 'import_customs', source_id: 'imp-1', subtotal: 300, tax: 45, total: 345,
  status: 'open', document_number: null, document_date: '2026-12-01', supplier: 'SENAE', ...over,
});

describe('Asientos de compras, importaciones e inventario (D73)', () => {
  const svc = new AccountingService({} as any);

  it('deuda nueva: tránsito + IVA pagado contra cuentas por pagar', async () => {
    const db = fakeDb({ payable: payable({}) });
    await svc.syncPayable(db.client, 'c1', 'pay-1');
    expect(db.byAccount()).toEqual({ inventory_transit: 300, iva_paid: 45, payables: -345 });
    expect(db.entries[0]).toEqual({ source_type: 'payable_sync', ref_type: 'payable' });
  });

  it('reliquidación: registra solo la diferencia', async () => {
    const db = fakeDb({
      payable: payable({ subtotal: 320, tax: 48, total: 368 }),
      posted: { total: 345, tax: 45, entries: 1 },
    });
    await svc.syncPayable(db.client, 'c1', 'pay-1');
    expect(db.byAccount()).toEqual({ inventory_transit: 20, iva_paid: 3, payables: -23 });
  });

  it('sin cambios no crea asiento', async () => {
    const db = fakeDb({ payable: payable({}), posted: { total: 345, tax: 45, entries: 1 } });
    expect(await svc.syncPayable(db.client, 'c1', 'pay-1')).toBeNull();
    expect(db.lines).toHaveLength(0);
  });

  it('deuda anulada: reversa todo lo registrado', async () => {
    const db = fakeDb({ payable: payable({ status: 'void' }), posted: { total: 345, tax: 45, entries: 1 } });
    await svc.syncPayable(db.client, 'c1', 'pay-1');
    expect(db.byAccount()).toEqual({ inventory_transit: -300, iva_paid: -45, payables: 345 });
    expect(db.balanced()).toBe(true);
  });

  it('gasto de importación después de recibir: inventario, costo de ventas y tránsito', async () => {
    const db = fakeDb({
      payable: payable({ source_type: 'import_cost', source_id: 'cost-1', subtotal: 100, tax: 15, total: 115 }),
      importCost: { amount: 100, after_receipt: true, sold_share: 30, in_transit_share: 20 },
    });
    await svc.syncPayable(db.client, 'c1', 'pay-1');
    expect(db.byAccount()).toEqual({ inventory: 50, cogs: 30, inventory_transit: 20, iva_paid: 15, payables: -115 });
  });

  it('los gastos del negocio no pasan por aquí (tienen su propio asiento)', async () => {
    const db = fakeDb({ payable: payable({ source_type: 'expense' }) });
    expect(await svc.syncPayable(db.client, 'c1', 'pay-1')).toBeNull();
  });

  it.each([
    ['opening', 10, { inventory: 25, equity_capital: -25 }],
    ['count', -4, { inventory_loss: 10, inventory: -10 }],
    ['count', 2, { inventory: 5, inventory_gain: -5 }],
    ['write_off', -1, { inventory_loss: 2.5, inventory: -2.5 }],
    ['sample', -2, { expenses: 5, inventory: -5 }],
  ] as const)('movimiento de inventario %s (%d u. a $2.50)', async (kind, qty, expected) => {
    const db = fakeDb({ movement: { id: 'm1', qty, unit_cost: 2.5, product: 'Tornillo', mdate: '2026-12-09', branch_id: null } });
    await svc.recordStockMovement(db.client, 'c1', 'm1', kind);
    expect(db.byAccount()).toEqual(expected);
    expect(db.balanced()).toBe(true);
  });
});
