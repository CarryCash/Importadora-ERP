import { anonymizePlan } from './privacy.service';

describe('D80 · anonimizar cliente', () => {
  it('sin deudas ni vales se puede; con comprobantes se conserva la identificación', () => {
    expect(anonymizePlan({ open_receivables: 0, open_credit_notes: 0, documents: 0, anonymized: false })).toEqual({ allowed: true, reasons: [], keeps_tax_data: false });
    expect(anonymizePlan({ open_receivables: 0, open_credit_notes: 0, documents: 3, anonymized: false }).keeps_tax_data).toBe(true);
  });

  it('deuda, vales sin usar o ya anonimizado lo impiden', () => {
    const p = anonymizePlan({ open_receivables: 12.5, open_credit_notes: 4, documents: 1, anonymized: true });
    expect(p.allowed).toBe(false);
    expect(p.reasons).toHaveLength(3);
    expect(p.reasons.join(' ')).toMatch(/12\.50 por cobrar/);
  });
});
