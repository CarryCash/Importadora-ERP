/**
 * Escape para contenido de texto. Igual que C14N (con la que el SRI valida la firma): solo &, < y >.
 * Si se escaparan comillas (`1/2"` → `&quot;`), la huella del comprobante no coincidiría y la firma sería inválida.
 */
const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** Escape para valores de atributo, igual que C14N: &, < y " (el > queda literal). */
const escAttr = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');

const f2 = (n: number) => (Math.round((Number(n) + Number.EPSILON) * 100) / 100).toFixed(2);
const f6 = (n: number) => Number(n || 0).toFixed(6);

/** Formato dd/mm/yyyy requerido por el SRI a partir de AAAA-MM-DD. */
export function sriDate(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

/** Dígito verificador Módulo 11 del SRI (pesos 2..7 de derecha a izquierda). */
export function mod11Sri(digits48: string): string {
  let factor = 2;
  let sum = 0;
  for (let i = digits48.length - 1; i >= 0; i--) {
    sum += Number(digits48[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const rem = 11 - (sum % 11);
  if (rem === 11) return '0';
  if (rem === 10) return '1';
  return String(rem);
}

/** Genera la clave de acceso SRI de 49 dígitos. */
export function buildAccessKey(input: {
  issueDate: string; // AAAA-MM-DD
  docType: SriDocType;
  ruc: string;
  environment: '1' | '2';
  establishment: string;
  emissionPoint: string;
  sequential: string;
  numericCode?: string;
}): string {
  const [y, m, d] = input.issueDate.slice(0, 10).split('-');
  const ddmmaaaa = `${d}${m}${y}`;
  const code8 = (input.numericCode || String(Math.floor(10000000 + Math.random() * 89999999))).padStart(8, '0').slice(0, 8);
  const raw48 =
    ddmmaaaa +
    input.docType +
    input.ruc.padStart(13, '0').slice(0, 13) +
    input.environment +
    input.establishment.padStart(3, '0').slice(0, 3) +
    input.emissionPoint.padStart(3, '0').slice(0, 3) +
    input.sequential.padStart(9, '0').slice(0, 9) +
    code8 +
    '1';
  return raw48 + mod11Sri(raw48);
}

/** Código de porcentaje IVA según tabla 17 del SRI. */
export function ivaPercentageCode(rate: number): string {
  const r = Math.round(Number(rate));
  if (r === 0) return '0';
  if (r === 12) return '2';
  if (r === 14) return '3';
  if (r === 15) return '4';
  if (r === 5) return '5';
  return '4';
}

export function buyerIdType(idType?: string | null, idNumber?: string | null): { code: string; value: string } {
  const num = String(idNumber ?? '').trim();
  const t = String(idType ?? '').toUpperCase();
  if (!num || num === '9999999999999') return { code: '07', value: '9999999999999' };
  if (t === 'RUC' || num.length === 13) return { code: '04', value: num };
  if (t === 'CEDULA' || num.length === 10) return { code: '05', value: num };
  return { code: '06', value: num };
}

/** Tipos de comprobante: 01 factura, 03 liquidación de compra, 04 nota de crédito, 05 nota de débito, 06 guía de remisión, 07 retención. */
export type SriDocType = '01' | '03' | '04' | '05' | '06' | '07';

export interface SriLineInput {
  code: string;
  description: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  /** ICE (D76): código de 4 dígitos, tarifa ad valorem y valor. El IVA se calcula sobre subtotal + ICE. */
  iceCode?: string | null;
  iceRate?: number;
  iceAmount?: number;
}

export interface SriCompanyInput {
  ruc: string;
  legalName: string;
  tradeName?: string | null;
  mainAddress: string;
  branchAddress?: string | null;
  accountingRequired: boolean;
  specialTaxpayerResolution?: string | null;
  withholdingAgentResolution?: string | null;
  rimpeLegend?: string | null;
}

function infoTributaria(input: {
  environment: '1' | '2';
  company: SriCompanyInput;
  docType: SriDocType;
  accessKey: string;
  establishment: string;
  emissionPoint: string;
  sequential: string;
}) {
  const c = input.company;
  return [
    '  <infoTributaria>',
    `    <ambiente>${input.environment}</ambiente>`,
    '    <tipoEmision>1</tipoEmision>',
    `    <razonSocial>${esc(c.legalName)}</razonSocial>`,
    c.tradeName ? `    <nombreComercial>${esc(c.tradeName)}</nombreComercial>` : null,
    `    <ruc>${esc(c.ruc)}</ruc>`,
    `    <claveAcceso>${input.accessKey}</claveAcceso>`,
    `    <codDoc>${input.docType}</codDoc>`,
    `    <estab>${input.establishment}</estab>`,
    `    <ptoEmi>${input.emissionPoint}</ptoEmi>`,
    `    <secuencial>${input.sequential}</secuencial>`,
    `    <dirMatriz>${esc(c.mainAddress)}</dirMatriz>`,
    c.withholdingAgentResolution ? `    <agenteRetencion>${esc(c.withholdingAgentResolution)}</agenteRetencion>` : null,
    c.rimpeLegend ? `    <contribuyenteRimpe>${esc(c.rimpeLegend)}</contribuyenteRimpe>` : null,
    '  </infoTributaria>',
  ]
    .filter(Boolean)
    .join('\n');
}

function groupTaxes(lines: SriLineInput[]) {
  const map = new Map<string, { kind: '2' | '3'; code: string; rate: number; base: number; tax: number }>();
  for (const l of lines) {
    const ice = Number(l.iceAmount || 0);
    if (l.iceCode && ice > 0) {
      const key = `3-${l.iceCode}`;
      const cur = map.get(key) ?? { kind: '3' as const, code: l.iceCode, rate: Number(l.iceRate || 0), base: 0, tax: 0 };
      cur.base += Number(l.subtotal);
      cur.tax += ice;
      map.set(key, cur);
    }
    const code = ivaPercentageCode(l.taxRate);
    const key = `2-${code}`;
    const cur = map.get(key) ?? { kind: '2' as const, code, rate: l.taxRate, base: 0, tax: 0 };
    cur.base += Number(l.subtotal) + ice;
    cur.tax += Number(l.taxAmount);
    map.set(key, cur);
  }
  // ICE primero: así lo lista el SRI en sus ejemplos.
  return Array.from(map.values()).sort((a, b) => b.kind.localeCompare(a.kind));
}

/** Impuestos de una línea de detalle (ICE si aplica, luego IVA). */
function lineTaxesXml(l: SriLineInput, indent = '      ') {
  const ice = Number(l.iceAmount || 0);
  const out = [`${indent}<impuestos>`];
  if (l.iceCode && ice > 0) {
    out.push(
      `${indent}  <impuesto>`,
      `${indent}    <codigo>3</codigo>`,
      `${indent}    <codigoPorcentaje>${esc(l.iceCode)}</codigoPorcentaje>`,
      `${indent}    <tarifa>${Number(l.iceRate || 0).toFixed(2)}</tarifa>`,
      `${indent}    <baseImponible>${f2(l.subtotal)}</baseImponible>`,
      `${indent}    <valor>${f2(ice)}</valor>`,
      `${indent}  </impuesto>`,
    );
  }
  out.push(
    `${indent}  <impuesto>`,
    `${indent}    <codigo>2</codigo>`,
    `${indent}    <codigoPorcentaje>${ivaPercentageCode(l.taxRate)}</codigoPorcentaje>`,
    `${indent}    <tarifa>${Number(l.taxRate).toFixed(0)}</tarifa>`,
    `${indent}    <baseImponible>${f2(Number(l.subtotal) + ice)}</baseImponible>`,
    `${indent}    <valor>${f2(l.taxAmount)}</valor>`,
    `${indent}  </impuesto>`,
    `${indent}</impuestos>`,
  );
  return out.join('\n');
}

function totalTaxesXml(taxes: ReturnType<typeof groupTaxes>, withRate: boolean) {
  return taxes.map((t) =>
    [
      '      <totalImpuesto>',
      `        <codigo>${t.kind}</codigo>`,
      `        <codigoPorcentaje>${esc(t.code)}</codigoPorcentaje>`,
      `        <baseImponible>${f2(t.base)}</baseImponible>`,
      withRate ? `        <tarifa>${t.kind === '3' ? Number(t.rate).toFixed(2) : Number(t.rate).toFixed(0)}</tarifa>` : null,
      `        <valor>${f2(t.tax)}</valor>`,
      '      </totalImpuesto>',
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

const sumIce = (lines: SriLineInput[]) => lines.reduce((s, l) => s + Number(l.iceAmount || 0), 0);

function infoAdicionalXml(items: Array<{ name: string; value: string }>) {
  const list = items.filter((i) => String(i.value ?? '').trim()).slice(0, 15);
  if (!list.length) return null;
  return ['  <infoAdicional>', ...list.map((i) => `    <campoAdicional nombre="${escAttr(i.name)}">${esc(i.value)}</campoAdicional>`), '  </infoAdicional>'].join('\n');
}

function detallesXml(lines: SriLineInput[], codeTag: 'codigoPrincipal' | 'codigoInterno') {
  return lines
    .map((l) =>
      [
        '    <detalle>',
        `      <${codeTag}>${esc(l.code || 'ITEM')}</${codeTag}>`,
        `      <descripcion>${esc(l.description)}</descripcion>`,
        `      <cantidad>${f6(l.quantity)}</cantidad>`,
        `      <precioUnitario>${f6(l.unitPrice)}</precioUnitario>`,
        `      <descuento>${f2(l.discount)}</descuento>`,
        `      <precioTotalSinImpuesto>${f2(l.subtotal)}</precioTotalSinImpuesto>`,
        lineTaxesXml(l),
        '    </detalle>',
      ].join('\n'),
    )
    .join('\n');
}

export function buildInvoiceXml(input: {
  environment: '1' | '2';
  accessKey: string;
  establishment: string;
  emissionPoint: string;
  sequential: string;
  issueDate: string;
  company: SriCompanyInput;
  buyer: {
    idType?: string | null;
    idNumber?: string | null;
    name: string;
    address?: string | null;
    email?: string | null;
    phone?: string | null;
  };
  lines: SriLineInput[];
  payments: Array<{ sriCode: string; amount: number }>;
  additionalInfo?: Array<{ name: string; value: string }>;
}): string {
  const buyer = buyerIdType(input.buyer.idType, input.buyer.idNumber);
  const totalSinImpuestos = input.lines.reduce((s, l) => s + Number(l.subtotal), 0);
  const totalDescuento = input.lines.reduce((s, l) => s + Number(l.discount), 0);
  const totalTax = input.lines.reduce((s, l) => s + Number(l.taxAmount), 0);
  const importeTotal = totalSinImpuestos + sumIce(input.lines) + totalTax;
  const taxes = groupTaxes(input.lines);

  const pagos = (input.payments.length ? input.payments : [{ sriCode: '01', amount: importeTotal }])
    .map(
      (p) =>
        `      <pago>\n        <formaPago>${esc(p.sriCode.padStart(2, '0'))}</formaPago>\n        <total>${f2(p.amount)}</total>\n      </pago>`,
    )
    .join('\n');

  const detalles = detallesXml(input.lines, 'codigoPrincipal');

  const infoAdic: Array<{ name: string; value: string }> = [...(input.additionalInfo ?? [])];
  if (input.buyer.email) infoAdic.push({ name: 'Email', value: input.buyer.email });
  if (input.buyer.phone) infoAdic.push({ name: 'Telefono', value: input.buyer.phone });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<factura id="comprobante" version="2.1.0">',
    infoTributaria({ ...input, docType: '01' }),
    '  <infoFactura>',
    `    <fechaEmision>${sriDate(input.issueDate)}</fechaEmision>`,
    `    <dirEstablecimiento>${esc(input.company.branchAddress || input.company.mainAddress)}</dirEstablecimiento>`,
    input.company.specialTaxpayerResolution
      ? `    <contribuyenteEspecial>${esc(input.company.specialTaxpayerResolution)}</contribuyenteEspecial>`
      : null,
    `    <obligadoContabilidad>${input.company.accountingRequired ? 'SI' : 'NO'}</obligadoContabilidad>`,
    `    <tipoIdentificacionComprador>${buyer.code}</tipoIdentificacionComprador>`,
    `    <razonSocialComprador>${esc(input.buyer.name || 'CONSUMIDOR FINAL')}</razonSocialComprador>`,
    `    <identificacionComprador>${esc(buyer.value)}</identificacionComprador>`,
    input.buyer.address ? `    <direccionComprador>${esc(input.buyer.address)}</direccionComprador>` : null,
    `    <totalSinImpuestos>${f2(totalSinImpuestos)}</totalSinImpuestos>`,
    `    <totalDescuento>${f2(totalDescuento)}</totalDescuento>`,
    '    <totalConImpuestos>',
    ...totalTaxesXml(taxes, true),
    '    </totalConImpuestos>',
    '    <propina>0.00</propina>',
    `    <importeTotal>${f2(importeTotal)}</importeTotal>`,
    '    <moneda>DOLAR</moneda>',
    '    <pagos>',
    pagos,
    '    </pagos>',
    '  </infoFactura>',
    '  <detalles>',
    detalles,
    '  </detalles>',
    infoAdic.length
      ? [
          '  <infoAdicional>',
          ...infoAdic
            .filter((i) => i.value.trim())
            .slice(0, 15)
            .map((i) => `    <campoAdicional nombre="${escAttr(i.name)}">${esc(i.value)}</campoAdicional>`),
          '  </infoAdicional>',
        ].join('\n')
      : null,
    '</factura>',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildCreditNoteXml(input: {
  environment: '1' | '2';
  accessKey: string;
  establishment: string;
  emissionPoint: string;
  sequential: string;
  issueDate: string;
  company: SriCompanyInput;
  buyer: {
    idType?: string | null;
    idNumber?: string | null;
    name: string;
    email?: string | null;
  };
  modifiedDocNumber: string;
  modifiedDocDate: string;
  reason: string;
  lines: SriLineInput[];
}): string {
  const buyer = buyerIdType(input.buyer.idType, input.buyer.idNumber);
  const totalSinImpuestos = input.lines.reduce((s, l) => s + Number(l.subtotal), 0);
  const totalTax = input.lines.reduce((s, l) => s + Number(l.taxAmount), 0);
  const valorModificacion = totalSinImpuestos + sumIce(input.lines) + totalTax;
  const taxes = groupTaxes(input.lines);

  const detalles = detallesXml(input.lines, 'codigoInterno');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<notaCredito id="comprobante" version="1.1.0">',
    infoTributaria({ ...input, docType: '04' }),
    '  <infoNotaCredito>',
    `    <fechaEmision>${sriDate(input.issueDate)}</fechaEmision>`,
    `    <dirEstablecimiento>${esc(input.company.branchAddress || input.company.mainAddress)}</dirEstablecimiento>`,
    `    <tipoIdentificacionComprador>${buyer.code}</tipoIdentificacionComprador>`,
    `    <razonSocialComprador>${esc(input.buyer.name || 'CONSUMIDOR FINAL')}</razonSocialComprador>`,
    `    <identificacionComprador>${esc(buyer.value)}</identificacionComprador>`,
    input.company.specialTaxpayerResolution
      ? `    <contribuyenteEspecial>${esc(input.company.specialTaxpayerResolution)}</contribuyenteEspecial>`
      : null,
    `    <obligadoContabilidad>${input.company.accountingRequired ? 'SI' : 'NO'}</obligadoContabilidad>`,
    '    <codDocModificado>01</codDocModificado>',
    `    <numDocModificado>${esc(input.modifiedDocNumber)}</numDocModificado>`,
    `    <fechaEmisionDocSustento>${sriDate(input.modifiedDocDate)}</fechaEmisionDocSustento>`,
    `    <totalSinImpuestos>${f2(totalSinImpuestos)}</totalSinImpuestos>`,
    `    <valorModificacion>${f2(valorModificacion)}</valorModificacion>`,
    '    <moneda>DOLAR</moneda>',
    '    <totalConImpuestos>',
    ...totalTaxesXml(taxes, false),
    '    </totalConImpuestos>',
    `    <motivo>${esc(input.reason || 'Devolución de mercadería')}</motivo>`,
    '  </infoNotaCredito>',
    '  <detalles>',
    detalles,
    '  </detalles>',
    input.buyer.email
      ? `  <infoAdicional>\n    <campoAdicional nombre="Email">${esc(input.buyer.email)}</campoAdicional>\n  </infoAdicional>`
      : null,
    '</notaCredito>',
  ]
    .filter(Boolean)
    .join('\n');
}

// ─── D76: nuevos comprobantes ────────────────────────────────────────────────

type Header = {
  environment: '1' | '2';
  accessKey: string;
  establishment: string;
  emissionPoint: string;
  sequential: string;
  issueDate: string;
  company: SriCompanyInput;
};

const specialTaxpayer = (c: SriCompanyInput, indent = '    ') =>
  c.specialTaxpayerResolution ? `${indent}<contribuyenteEspecial>${esc(c.specialTaxpayerResolution)}</contribuyenteEspecial>` : null;

/** Número de documento con guiones (001-001-000000123) para los comprobantes que lo piden así. */
export function dashedDocNumber(n: string) {
  const d = String(n || '').replace(/\D/g, '');
  return d.length === 15 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : String(n || '');
}

/** Código de impuesto de una retención: 1 renta, 2 IVA, 6 ISD. */
export function withholdingTaxCode(kind: 'renta' | 'iva' | 'isd') {
  return kind === 'iva' ? '2' : kind === 'isd' ? '6' : '1';
}

/** Comprobante de retención v2.0.0 (con documentos sustento). */
export function buildWithholdingXml(
  input: Header & {
    subject: { idType?: string | null; idNumber: string; name: string; related: boolean; email?: string | null };
    fiscalPeriod: string; // MM/AAAA
    support: {
      sustentoCode: string;
      docType: string;
      docNumber: string; // 15 dígitos
      issueDate: string;
      authorization?: string | null;
      subtotal: number;
      total: number;
      taxRate: number;
      tax: number;
      paymentCode: string;
    };
    lines: Array<{ taxKind: 'renta' | 'iva' | 'isd'; code: string; base: number; rate: number; amount: number }>;
  },
): string {
  const subj = buyerIdType(input.subject.idType, input.subject.idNumber);
  const sup = input.support;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<comprobanteRetencion id="comprobante" version="2.0.0">',
    infoTributaria({ ...input, docType: '07' }),
    '  <infoCompRetencion>',
    `    <fechaEmision>${sriDate(input.issueDate)}</fechaEmision>`,
    `    <dirEstablecimiento>${esc(input.company.branchAddress || input.company.mainAddress)}</dirEstablecimiento>`,
    specialTaxpayer(input.company),
    `    <obligadoContabilidad>${input.company.accountingRequired ? 'SI' : 'NO'}</obligadoContabilidad>`,
    `    <tipoIdentificacionSujetoRetenido>${subj.code}</tipoIdentificacionSujetoRetenido>`,
    `    <parteRel>${input.subject.related ? 'SI' : 'NO'}</parteRel>`,
    `    <razonSocialSujetoRetenido>${esc(input.subject.name)}</razonSocialSujetoRetenido>`,
    `    <identificacionSujetoRetenido>${esc(subj.value)}</identificacionSujetoRetenido>`,
    `    <periodoFiscal>${esc(input.fiscalPeriod)}</periodoFiscal>`,
    '  </infoCompRetencion>',
    '  <docsSustento>',
    '    <docSustento>',
    `      <codSustento>${esc(sup.sustentoCode)}</codSustento>`,
    `      <codDocSustento>${esc(sup.docType)}</codDocSustento>`,
    `      <numDocSustento>${esc(String(sup.docNumber).replace(/\D/g, ''))}</numDocSustento>`,
    `      <fechaEmisionDocSustento>${sriDate(sup.issueDate)}</fechaEmisionDocSustento>`,
    sup.authorization ? `      <numAutDocSustento>${esc(sup.authorization)}</numAutDocSustento>` : null,
    '      <pagoLocExt>01</pagoLocExt>',
    `      <totalSinImpuestos>${f2(sup.subtotal)}</totalSinImpuestos>`,
    `      <importeTotal>${f2(sup.total)}</importeTotal>`,
    '      <impuestosDocSustento>',
    '        <impuestoDocSustento>',
    '          <codImpuestoDocSustento>2</codImpuestoDocSustento>',
    `          <codigoPorcentaje>${ivaPercentageCode(sup.taxRate)}</codigoPorcentaje>`,
    `          <baseImponible>${f2(sup.subtotal)}</baseImponible>`,
    `          <tarifa>${Number(sup.taxRate).toFixed(0)}</tarifa>`,
    `          <valorImpuesto>${f2(sup.tax)}</valorImpuesto>`,
    '        </impuestoDocSustento>',
    '      </impuestosDocSustento>',
    '      <retenciones>',
    ...input.lines.map((l) =>
      [
        '        <retencion>',
        `          <codigo>${withholdingTaxCode(l.taxKind)}</codigo>`,
        `          <codigoRetencion>${esc(l.code)}</codigoRetencion>`,
        `          <baseImponible>${f2(l.base)}</baseImponible>`,
        `          <porcentajeRetener>${Number(l.rate).toFixed(2)}</porcentajeRetener>`,
        `          <valorRetenido>${f2(l.amount)}</valorRetenido>`,
        '        </retencion>',
      ].join('\n'),
    ),
    '      </retenciones>',
    '      <pagos>',
    '        <pago>',
    `          <formaPago>${esc(sup.paymentCode.padStart(2, '0'))}</formaPago>`,
    `          <total>${f2(sup.total)}</total>`,
    '        </pago>',
    '      </pagos>',
    '    </docSustento>',
    '  </docsSustento>',
    infoAdicionalXml(input.subject.email ? [{ name: 'Email', value: input.subject.email }] : []),
    '</comprobanteRetencion>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Liquidación de compra de bienes y prestación de servicios v1.1.0. */
export function buildPurchaseSettlementXml(
  input: Header & {
    supplier: { idType?: string | null; idNumber: string; name: string; address?: string | null; email?: string | null };
    lines: SriLineInput[];
    paymentCode: string;
  },
): string {
  const sup = buyerIdType(input.supplier.idType, input.supplier.idNumber);
  const totalSinImpuestos = input.lines.reduce((s, l) => s + Number(l.subtotal), 0);
  const totalDescuento = input.lines.reduce((s, l) => s + Number(l.discount), 0);
  const total = totalSinImpuestos + sumIce(input.lines) + input.lines.reduce((s, l) => s + Number(l.taxAmount), 0);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<liquidacionCompra id="comprobante" version="1.1.0">',
    infoTributaria({ ...input, docType: '03' }),
    '  <infoLiquidacionCompra>',
    `    <fechaEmision>${sriDate(input.issueDate)}</fechaEmision>`,
    `    <dirEstablecimiento>${esc(input.company.branchAddress || input.company.mainAddress)}</dirEstablecimiento>`,
    specialTaxpayer(input.company),
    `    <obligadoContabilidad>${input.company.accountingRequired ? 'SI' : 'NO'}</obligadoContabilidad>`,
    `    <tipoIdentificacionProveedor>${sup.code}</tipoIdentificacionProveedor>`,
    `    <razonSocialProveedor>${esc(input.supplier.name)}</razonSocialProveedor>`,
    `    <identificacionProveedor>${esc(sup.value)}</identificacionProveedor>`,
    input.supplier.address ? `    <direccionProveedor>${esc(input.supplier.address)}</direccionProveedor>` : null,
    `    <totalSinImpuestos>${f2(totalSinImpuestos)}</totalSinImpuestos>`,
    `    <totalDescuento>${f2(totalDescuento)}</totalDescuento>`,
    '    <totalConImpuestos>',
    ...totalTaxesXml(groupTaxes(input.lines), true),
    '    </totalConImpuestos>',
    `    <importeTotal>${f2(total)}</importeTotal>`,
    '    <moneda>DOLAR</moneda>',
    '    <pagos>',
    '      <pago>',
    `        <formaPago>${esc(input.paymentCode.padStart(2, '0'))}</formaPago>`,
    `        <total>${f2(total)}</total>`,
    '      </pago>',
    '    </pagos>',
    '  </infoLiquidacionCompra>',
    '  <detalles>',
    detallesXml(input.lines, 'codigoPrincipal'),
    '  </detalles>',
    infoAdicionalXml(input.supplier.email ? [{ name: 'Email', value: input.supplier.email }] : []),
    '</liquidacionCompra>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Nota de débito v1.0.0 (cargos adicionales sobre una factura). */
export function buildDebitNoteXml(
  input: Header & {
    buyer: { idType?: string | null; idNumber?: string | null; name: string; email?: string | null };
    modifiedDocNumber: string;
    modifiedDocDate: string;
    taxRate: number;
    reasons: Array<{ reason: string; amount: number }>;
    paymentCode: string;
  },
): string {
  const buyer = buyerIdType(input.buyer.idType, input.buyer.idNumber);
  const subtotal = input.reasons.reduce((s, r) => s + Number(r.amount), 0);
  const tax = Math.round(subtotal * (input.taxRate / 100) * 100) / 100;
  const total = subtotal + tax;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<notaDebito id="comprobante" version="1.0.0">',
    infoTributaria({ ...input, docType: '05' }),
    '  <infoNotaDebito>',
    `    <fechaEmision>${sriDate(input.issueDate)}</fechaEmision>`,
    `    <dirEstablecimiento>${esc(input.company.branchAddress || input.company.mainAddress)}</dirEstablecimiento>`,
    `    <tipoIdentificacionComprador>${buyer.code}</tipoIdentificacionComprador>`,
    `    <razonSocialComprador>${esc(input.buyer.name)}</razonSocialComprador>`,
    `    <identificacionComprador>${esc(buyer.value)}</identificacionComprador>`,
    specialTaxpayer(input.company),
    `    <obligadoContabilidad>${input.company.accountingRequired ? 'SI' : 'NO'}</obligadoContabilidad>`,
    '    <codDocModificado>01</codDocModificado>',
    `    <numDocModificado>${esc(dashedDocNumber(input.modifiedDocNumber))}</numDocModificado>`,
    `    <fechaEmisionDocSustento>${sriDate(input.modifiedDocDate)}</fechaEmisionDocSustento>`,
    `    <totalSinImpuestos>${f2(subtotal)}</totalSinImpuestos>`,
    '    <impuestos>',
    '      <impuesto>',
    '        <codigo>2</codigo>',
    `        <codigoPorcentaje>${ivaPercentageCode(input.taxRate)}</codigoPorcentaje>`,
    `        <tarifa>${Number(input.taxRate).toFixed(0)}</tarifa>`,
    `        <baseImponible>${f2(subtotal)}</baseImponible>`,
    `        <valor>${f2(tax)}</valor>`,
    '      </impuesto>',
    '    </impuestos>',
    `    <valorTotal>${f2(total)}</valorTotal>`,
    '    <pagos>',
    '      <pago>',
    `        <formaPago>${esc(input.paymentCode.padStart(2, '0'))}</formaPago>`,
    `        <total>${f2(total)}</total>`,
    '      </pago>',
    '    </pagos>',
    '  </infoNotaDebito>',
    '  <motivos>',
    ...input.reasons.map((r) => `    <motivo>\n      <razon>${esc(r.reason)}</razon>\n      <valor>${f2(r.amount)}</valor>\n    </motivo>`),
    '  </motivos>',
    infoAdicionalXml(input.buyer.email ? [{ name: 'Email', value: input.buyer.email }] : []),
    '</notaDebito>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Guía de remisión v1.1.0 (un destinatario por guía). */
export function buildDeliveryGuideXml(
  input: Omit<Header, 'issueDate'> & {
    departureAddress: string;
    carrier: { idType?: string | null; idNumber: string; name: string };
    plate: string;
    startDate: string;
    endDate: string;
    recipient: {
      idNumber: string;
      name: string;
      address: string;
      reason: string;
      route?: string | null;
      supportDocType?: string | null;
      supportDocNumber?: string | null;
      supportAuthorization?: string | null;
      supportIssueDate?: string | null;
    };
    items: Array<{ code: string; description: string; quantity: number }>;
    additionalInfo?: Array<{ name: string; value: string }>;
  },
): string {
  const carrier = buyerIdType(input.carrier.idType, input.carrier.idNumber);
  const r = input.recipient;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<guiaRemision id="comprobante" version="1.1.0">',
    infoTributaria({ ...input, docType: '06' }),
    '  <infoGuiaRemision>',
    `    <dirEstablecimiento>${esc(input.company.branchAddress || input.company.mainAddress)}</dirEstablecimiento>`,
    `    <dirPartida>${esc(input.departureAddress)}</dirPartida>`,
    `    <razonSocialTransportista>${esc(input.carrier.name)}</razonSocialTransportista>`,
    `    <tipoIdentificacionTransportista>${carrier.code}</tipoIdentificacionTransportista>`,
    `    <rucTransportista>${esc(carrier.value)}</rucTransportista>`,
    `    <obligadoContabilidad>${input.company.accountingRequired ? 'SI' : 'NO'}</obligadoContabilidad>`,
    specialTaxpayer(input.company),
    `    <fechaIniTransporte>${sriDate(input.startDate)}</fechaIniTransporte>`,
    `    <fechaFinTransporte>${sriDate(input.endDate)}</fechaFinTransporte>`,
    `    <placa>${esc(input.plate)}</placa>`,
    '  </infoGuiaRemision>',
    '  <destinatarios>',
    '    <destinatario>',
    `      <identificacionDestinatario>${esc(r.idNumber)}</identificacionDestinatario>`,
    `      <razonSocialDestinatario>${esc(r.name)}</razonSocialDestinatario>`,
    `      <dirDestinatario>${esc(r.address)}</dirDestinatario>`,
    `      <motivoTraslado>${esc(r.reason)}</motivoTraslado>`,
    r.route ? `      <ruta>${esc(r.route)}</ruta>` : null,
    r.supportDocType && r.supportDocNumber ? `      <codDocSustento>${esc(r.supportDocType)}</codDocSustento>` : null,
    r.supportDocType && r.supportDocNumber ? `      <numDocSustento>${esc(dashedDocNumber(r.supportDocNumber))}</numDocSustento>` : null,
    r.supportDocType && r.supportAuthorization ? `      <numAutDocSustento>${esc(r.supportAuthorization)}</numAutDocSustento>` : null,
    r.supportDocType && r.supportIssueDate ? `      <fechaEmisionDocSustento>${sriDate(r.supportIssueDate)}</fechaEmisionDocSustento>` : null,
    '      <detalles>',
    ...input.items.map((i) =>
      [
        '        <detalle>',
        `          <codigoInterno>${esc(i.code || 'ITEM')}</codigoInterno>`,
        `          <descripcion>${esc(i.description)}</descripcion>`,
        `          <cantidad>${f6(i.quantity)}</cantidad>`,
        '        </detalle>',
      ].join('\n'),
    ),
    '      </detalles>',
    '    </destinatario>',
    '  </destinatarios>',
    infoAdicionalXml(input.additionalInfo ?? []),
    '</guiaRemision>',
  ]
    .filter(Boolean)
    .join('\n');
}
