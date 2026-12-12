import { buildDebitNoteXml, buildDeliveryGuideXml, buildInvoiceXml, buildPurchaseSettlementXml, buildWithholdingXml, dashedDocNumber } from './xml-builder';
import { nextRetryDelayMinutes, withProviderRuc } from './sri-electronic.service';

const company = { ruc: '1790012345001', legalName: 'IMPORTADORA S.A.', mainAddress: 'Quito', accountingRequired: true };
const header = { environment: '1' as const, accessKey: '1'.repeat(49), establishment: '001', emissionPoint: '001', sequential: '000000001', issueDate: '2026-12-10', company };

describe('XML SRI D76', () => {
  it('factura con ICE: impuesto 3 y el IVA sobre precio + ICE', () => {
    const xml = buildInvoiceXml({
      ...header,
      buyer: { idType: 'RUC', idNumber: '1790000000001', name: 'Cliente' },
      lines: [{ code: 'A', description: 'Bebida', quantity: 1, unitPrice: 100, discount: 0, subtotal: 100, taxRate: 15, taxAmount: 16.5, iceCode: '3051', iceRate: 10, iceAmount: 10 }],
      payments: [{ sriCode: '01', amount: 126.5 }],
    });
    expect(xml).toContain('<codigo>3</codigo>');
    expect(xml).toContain('<codigoPorcentaje>3051</codigoPorcentaje>');
    expect(xml).toContain('<baseImponible>110.00</baseImponible>');
    expect(xml).toContain('<importeTotal>126.50</importeTotal>');
  });

  it('retención v2.0.0 con renta e IVA', () => {
    const xml = buildWithholdingXml({
      ...header,
      subject: { idType: 'RUC', idNumber: '1790000000001', name: 'Proveedor', related: false },
      fiscalPeriod: '12/2026',
      support: { sustentoCode: '01', docType: '01', docNumber: '001-002-000000123', issueDate: '2026-12-08', subtotal: 100, total: 115, taxRate: 15, tax: 15, paymentCode: '20' },
      lines: [
        { taxKind: 'renta', code: '312', base: 100, rate: 1.75, amount: 1.75 },
        { taxKind: 'iva', code: '1', base: 15, rate: 30, amount: 4.5 },
      ],
    });
    expect(xml).toContain('<comprobanteRetencion id="comprobante" version="2.0.0">');
    expect(xml).toContain('<codDoc>07</codDoc>');
    expect(xml).toContain('<numDocSustento>001002000000123</numDocSustento>');
    expect(xml).toContain('<codigo>2</codigo>\n          <codigoRetencion>1</codigoRetencion>');
    expect(xml).toContain('<periodoFiscal>12/2026</periodoFiscal>');
  });

  it('liquidación, nota de débito y guía', () => {
    const lq = buildPurchaseSettlementXml({ ...header, supplier: { idNumber: '1712345678', name: 'Juan' }, lines: [{ code: 'X', description: 'Maíz', quantity: 2, unitPrice: 10, discount: 0, subtotal: 20, taxRate: 0, taxAmount: 0 }], paymentCode: '01' });
    expect(lq).toContain('<codDoc>03</codDoc>');
    expect(lq).toContain('<tipoIdentificacionProveedor>05</tipoIdentificacionProveedor>');
    const nd = buildDebitNoteXml({ ...header, buyer: { idNumber: '1790000000001', name: 'Cliente' }, modifiedDocNumber: '001001000000045', modifiedDocDate: '2026-12-01', taxRate: 15, reasons: [{ reason: 'Interés por mora', amount: 10 }], paymentCode: '20' });
    expect(nd).toContain('<numDocModificado>001-001-000000045</numDocModificado>');
    expect(nd).toContain('<valorTotal>11.50</valorTotal>');
    const { issueDate: _ignored, ...h } = header;
    const gr = buildDeliveryGuideXml({ ...h, departureAddress: 'Bodega', carrier: { idNumber: '1790000000001', name: 'Trans' }, plate: 'PBA1234', startDate: '2026-12-10', endDate: '2026-12-11', recipient: { idNumber: '1790000000001', name: 'Cliente', address: 'Guayaquil', reason: 'Venta' }, items: [{ code: 'A', description: 'Caja', quantity: 3 }] });
    expect(gr).toContain('<guiaRemision id="comprobante" version="1.1.0">');
    expect(gr).toContain('<placa>PBA1234</placa>');
  });

  it('RUC del proveedor del sistema en información adicional (Res. NAC-DGERCGC26-00000027)', () => {
    const base = '<factura>\n  <detalles/>\n</factura>';
    const out = withProviderRuc(base, '0999999999001');
    expect(out).toContain('<campoAdicional nombre="RUC Proveedor">0999999999001</campoAdicional>');
    expect(out.endsWith('</factura>')).toBe(true);
    expect(withProviderRuc(out, '0999999999001')).toBe(out);
    expect(withProviderRuc(base, null)).toBe(base);
  });

  it('reintentos escalonados y número con guiones', () => {
    expect([0, 1, 2, 3, 9].map(nextRetryDelayMinutes)).toEqual([5, 15, 60, 180, 180]);
    expect(dashedDocNumber('001001000000045')).toBe('001-001-000000045');
  });
});
