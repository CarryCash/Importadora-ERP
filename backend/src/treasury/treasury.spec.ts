import { nextSriDue, occurrences, parseBankAmount, parseBankDate, sriDueDay, TreasuryService } from './treasury.service';

describe('Tesorería D78: lectura del estado de cuenta', () => {
  it('lee fechas en los formatos de los bancos', () => {
    expect(parseBankDate('05/12/2026', 'dmy')).toBe('2026-12-05');
    expect(parseBankDate('12/05/2026', 'mdy')).toBe('2026-12-05');
    expect(parseBankDate('2026-12-05', 'dmy')).toBe('2026-12-05');
    expect(parseBankDate('5-12-26', 'dmy')).toBe('2026-12-05');
    expect(parseBankDate(46361, 'dmy')).toBe('2026-12-05');
    expect(parseBankDate('31/02/2026', 'dmy')).toBeNull();
    expect(parseBankDate('Saldo anterior', 'dmy')).toBeNull();
  });

  it('lee montos con coma o punto, $ y negativos', () => {
    expect(parseBankAmount('1.234,56', ',')).toBe(1234.56);
    expect(parseBankAmount('$1,234.56', '.')).toBe(1234.56);
    expect(parseBankAmount('(45.10)', '.')).toBe(-45.1);
    expect(parseBankAmount('-45.10', '.')).toBe(-45.1);
    expect(parseBankAmount('45.10-', '.')).toBe(-45.1);
    expect(parseBankAmount('', '.')).toBeNull();
    expect(parseBankAmount('abc', '.')).toBeNull();
  });

  it('aplica la plantilla: débito y crédito separados, filas de encabezado y errores', () => {
    const svc = new TreasuryService({} as any, {} as any);
    const rows = [
      ['Fecha', 'Concepto', 'Doc', 'Débito', 'Crédito', 'Saldo'],
      ['01/12/2026', 'Depósito', '123', '', '500.00', '1500.00'],
      ['02/12/2026', 'Comisión', '', '2.50', '', '1497.50'],
      ['', '', '', '', '', ''],
      ['xx', 'Mal', '', '1', '', ''],
    ];
    const out = svc.parseRows(rows, { header_rows: 1, date: 0, description: 1, reference: 2, amount: null, debit: 3, credit: 4, balance: 5, date_format: 'dmy', decimal: '.' });
    expect(out.lines.map((l) => l.amount)).toEqual([500, -2.5]);
    expect(out.lines[0]).toMatchObject({ line_date: '2026-12-01', reference: '123', balance: 1500 });
    expect(out.errors).toEqual([{ row: 5, reason: 'Fecha no reconocida' }]);
  });
});

describe('Tesorería D78: fechas del flujo de caja', () => {
  it('vencimiento del SRI por noveno dígito del RUC', () => {
    expect(sriDueDay('1790012355001')).toBe(18); // noveno dígito 5
    expect(sriDueDay('1790012300001')).toBe(28); // noveno dígito 0
    expect(nextSriDue('1790012315001', '2026-12-05')).toBe('2026-12-10');
    expect(nextSriDue('1790012315001', '2026-12-12')).toBe('2027-01-10');
  });

  it('gastos fijos mensuales, semanales y fin de mes', () => {
    expect(occurrences({ frequency: 'monthly', day_of: 31, start_date: '2026-01-01', end_date: null }, '2027-01-15', '2027-03-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect(occurrences({ frequency: 'weekly', day_of: 5, start_date: '2026-12-01', end_date: null }, '2026-12-12', '2026-12-31')).toEqual(['2026-12-18', '2026-12-25']);
    expect(occurrences({ frequency: 'yearly', day_of: 15, start_date: '2026-04-15', end_date: null }, '2026-12-12', '2027-06-30')).toEqual(['2027-04-15']);
    expect(occurrences({ frequency: 'monthly', day_of: 5, start_date: '2026-12-01', end_date: '2027-01-31' }, '2026-12-12', '2027-06-30')).toEqual(['2027-01-05']);
  });
});
