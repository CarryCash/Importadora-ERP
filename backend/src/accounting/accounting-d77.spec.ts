import { ConflictException } from '@nestjs/common';
import { AccountingService } from './accounting.service';

/** Cliente simulado: meses cerrados, política y tipos de cuenta configurables; guarda lo insertado. */
function fakeClient(opts: { closed?: string[]; policy?: string; types?: Record<string, string>; branchCc?: string | null }) {
  const entries: any[][] = [];
  const lines: any[][] = [];
  const client = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM accounting_periods')) return { rows: [], rowCount: (opts.closed ?? []).includes(params[1]) ? 1 : 0 };
      if (sql.includes('FROM accounting_settings')) return { rows: [{ closed_period_policy: opts.policy ?? 'next_open' }], rowCount: 1 };
      if (sql.includes('FROM branches')) return { rows: [{ cost_center_id: opts.branchCc ?? null }], rowCount: 1 };
      if (sql.includes('SELECT id, account_type FROM accounting_accounts'))
        return { rows: Object.entries(opts.types ?? {}).map(([id, account_type]) => ({ id, account_type })), rowCount: 1 };
      if (sql.includes('accounting_entry_sequences')) return { rows: [{ last_sequence: 1 }], rowCount: 1 };
      if (sql.includes('INSERT INTO journal_entries')) {
        entries.push(params);
        return { rows: [{ id: 'e-1' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO journal_entry_lines')) {
        lines.push(params);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }),
  };
  return { client, entries, lines };
}

const base = {
  companyId: '00000000-0000-0000-0000-000000000001',
  description: 'Prueba',
  lines: [
    { accountId: 'cash', debit: 100, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 100 },
  ],
};

describe('Contabilidad D77: períodos y centros de costo', () => {
  it('rechaza un asiento manual en un mes cerrado', async () => {
    const { client } = fakeClient({ closed: ['2026-11'] });
    await expect(new AccountingService({} as any).postEntry(client, { ...base, entryDate: '2026-11-20', sourceType: 'manual' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('pasa un movimiento automático al primer mes abierto y guarda la fecha original', async () => {
    const { client, entries } = fakeClient({ closed: ['2026-10', '2026-11'] });
    await new AccountingService({} as any).postEntry(client, { ...base, entryDate: '2026-10-15', sourceType: 'sale', sourceId: 's-1' });
    expect(entries[0][3]).toBe('2026-12-01');
    expect(entries[0][12]).toBe('2026-10-15');
  });

  it('rechaza el automático si la política es rechazar', async () => {
    const { client } = fakeClient({ closed: ['2026-11'], policy: 'reject' });
    await expect(
      new AccountingService({} as any).postEntry(client, { ...base, entryDate: '2026-11-03', sourceType: 'sale', sourceId: 's-2' }),
    ).rejects.toThrow(ConflictException);
  });

  it('el cierre de año sí escribe en un mes cerrado', async () => {
    const { client, entries } = fakeClient({ closed: ['2026-12'] });
    await new AccountingService({} as any).postEntry(client, { ...base, entryDate: '2026-12-31', sourceType: 'year_close', allowClosedPeriod: true });
    expect(entries[0][3]).toBe('2026-12-31');
  });

  it('pone el centro de costo de la sucursal solo en cuentas de resultados', async () => {
    const { client, lines } = fakeClient({ types: { cash: 'asset', sales: 'income' }, branchCc: 'cc-norte' });
    await new AccountingService({} as any).postEntry(client, { ...base, branchId: 'br-1', entryDate: '2026-12-05', sourceType: 'sale', sourceId: 's-3' });
    expect(lines[0][7]).toBeNull();
    expect(lines[1][7]).toBe('cc-norte');
  });
});
