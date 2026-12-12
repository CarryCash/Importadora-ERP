import { BadRequestException } from '@nestjs/common';
import { AccountingService } from './accounting.service';

describe('AccountingService (partida doble)', () => {
  it('rechaza un asiento descuadrado', async () => {
    const svc = new AccountingService({} as any);
    const client = {
      query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
    };
    await expect(
      svc.postEntry(client, {
        companyId: '00000000-0000-0000-0000-000000000001',
        entryDate: '2026-12-08',
        sourceType: 'manual',
        description: 'Descuadrado',
        lines: [
          { accountId: 'acc-1', debit: 100, credit: 0 },
          { accountId: 'acc-2', debit: 0, credit: 90 },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('genera asiento balanceado de venta con efectivo, crédito, IVA y costo', async () => {
    const insertedLines: Array<{ account_id: string; debit: number; credit: number }> = [];
    const client = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM sales WHERE id =')) {
          return {
            rows: [
              {
                id: 'sale-1',
                branch_id: 'br-1',
                sale_number: 'VTA-001',
                sale_date: '2026-12-08',
                status: 'completed',
                total_amount: 115,
                tax: 15,
                cogs_total: 60,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM accounting_accounts')) {
          return {
            rows: [
              { id: 'acc-cash', system_key: 'cash' },
              { id: 'acc-bank', system_key: 'bank' },
              { id: 'acc-rec', system_key: 'receivables' },
              { id: 'acc-adv', system_key: 'advances' },
              { id: 'acc-sales', system_key: 'sales' },
              { id: 'acc-iva', system_key: 'iva_collected' },
              { id: 'acc-cogs', system_key: 'cogs' },
              { id: 'acc-inv', system_key: 'inventory' },
              { id: 'acc-exp', system_key: 'expenses' },
              { id: 'acc-pay', system_key: 'payables' },
            ],
            rowCount: 10,
          };
        }
        if (sql.includes('FROM sale_payments')) {
          return { rows: [{ method: 'cash', amount: 50 }], rowCount: 1 };
        }
        if (sql.includes('FROM receivables')) {
          return { rows: [{ amount: 65 }], rowCount: 1 };
        }
        if (sql.includes('FROM journal_entries WHERE company_id')) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('INSERT INTO accounting_entry_sequences')) {
          return { rows: [{ last_sequence: 1 }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO journal_entries')) {
          return { rows: [{ id: 'entry-1' }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO journal_entry_lines')) {
          insertedLines.push({
            account_id: String(params?.[2]),
            debit: Number(params?.[5]),
            credit: Number(params?.[6]),
          });
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };

    const svc = new AccountingService({} as any);
    const id = await svc.recordSale(client, 'comp-1', 'sale-1', 'user-1');
    expect(id).toBe('entry-1');

    const totalDebit = insertedLines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = insertedLines.reduce((s, l) => s + l.credit, 0);
    expect(totalDebit).toBe(175); // 50 cash + 65 receivables + 60 COGS
    expect(totalCredit).toBe(175); // 100 sales + 15 IVA + 60 inventory
  });
});
