import * as forge from 'node-forge';
import { buildAccessKey, buildCreditNoteXml, buildInvoiceXml, mod11Sri } from './xml-builder';
import { decryptData, encryptData, inspectP12, signSriXml } from './p12-signer';

describe('SRI Ecuador XML & XAdES-BES', () => {
  it('genera clave de acceso válida de 49 dígitos con módulo 11', () => {
    const key = buildAccessKey({
      issueDate: '2026-12-07',
      docType: '01',
      ruc: '1790016919001',
      environment: '1',
      establishment: '001',
      emissionPoint: '002',
      sequential: '000000123',
      numericCode: '12345678',
    });
    expect(key).toHaveLength(49);
    expect(key.startsWith('07122026011790016919001100100200000012312345678')).toBe(true);
    expect(key[48]).toBe(mod11Sri(key.slice(0, 48)));
  });

  it('arma XML de Factura 2.1.0 con IVA 15% y pagos SRI', () => {
    const key = buildAccessKey({
      issueDate: '2026-12-07',
      docType: '01',
      ruc: '1790016919001',
      environment: '1',
      establishment: '001',
      emissionPoint: '001',
      sequential: '000000001',
      numericCode: '87654321',
    });
    const xml = buildInvoiceXml({
      environment: '1',
      accessKey: key,
      establishment: '001',
      emissionPoint: '001',
      sequential: '000000001',
      issueDate: '2026-12-07',
      company: {
        ruc: '1790016919001',
        legalName: 'IMPORTADORA PRUEBA S.A.',
        tradeName: 'IMPORTADORA PRUEBA',
        mainAddress: 'Av. Amazonas N34-120',
        accountingRequired: true,
      },
      buyer: {
        idType: 'CEDULA',
        idNumber: '1710034065',
        name: 'JUAN PEREZ',
        email: 'juan@ejemplo.com',
      },
      lines: [
        {
          code: 'SKU-1',
          description: 'Taladro Industrial',
          quantity: 1,
          unitPrice: 100,
          discount: 0,
          subtotal: 100,
          taxRate: 15,
          taxAmount: 15,
        },
      ],
      payments: [{ sriCode: '01', amount: 115 }],
    });

    expect(xml).toContain('<factura id="comprobante" version="2.1.0">');
    expect(xml).toContain(`<claveAcceso>${key}</claveAcceso>`);
    expect(xml).toContain('<codigoPorcentaje>4</codigoPorcentaje>');
    expect(xml).toContain('<importeTotal>115.00</importeTotal>');
    expect(xml).toContain('<formaPago>01</formaPago>');
  });

  it('arma XML de Nota de Crédito 1.1.0', () => {
    const key = buildAccessKey({
      issueDate: '2026-12-07',
      docType: '04',
      ruc: '1790016919001',
      environment: '1',
      establishment: '001',
      emissionPoint: '001',
      sequential: '000000005',
      numericCode: '11223344',
    });
    const xml = buildCreditNoteXml({
      environment: '1',
      accessKey: key,
      establishment: '001',
      emissionPoint: '001',
      sequential: '000000005',
      issueDate: '2026-12-07',
      company: {
        ruc: '1790016919001',
        legalName: 'IMPORTADORA PRUEBA S.A.',
        mainAddress: 'Av. Amazonas',
        accountingRequired: true,
      },
      buyer: { idType: 'CEDULA', idNumber: '1710034065', name: 'JUAN PEREZ' },
      modifiedDocNumber: '001-001-000000001',
      modifiedDocDate: '2026-12-07',
      reason: 'Devolución de mercadería',
      lines: [
        {
          code: 'SKU-1',
          description: 'Taladro Industrial',
          quantity: 1,
          unitPrice: 100,
          discount: 0,
          subtotal: 100,
          taxRate: 15,
          taxAmount: 15,
        },
      ],
    });
    expect(xml).toContain('<notaCredito id="comprobante" version="1.1.0">');
    expect(xml).toContain('<numDocModificado>001-001-000000001</numDocModificado>');
    expect(xml).toContain('<valorModificacion>115.00</valorModificacion>');
  });

  it('cifra, inspecciona .p12 y firma XML en formato XAdES-BES', () => {
    const keys = forge.pki.rsa.generateKeyPair(1024);
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = '01';
    cert.validity.notBefore = new Date(Date.now() - 60_000);
    cert.validity.notAfter = new Date(Date.now() + 86_400_000);
    const attrs = [{ name: 'commonName', value: 'PRUEBA SRI' }];
    cert.setSubject(attrs);
    cert.setIssuer(attrs);
    cert.sign(keys.privateKey, forge.md.sha256.create());

    const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], 'clave123');
    const p12Buf = Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary');

    const enc = encryptData(p12Buf);
    const dec = decryptData(enc);
    expect(dec.equals(p12Buf)).toBe(true);

    const meta = inspectP12(dec, 'clave123');
    expect(meta.subject).toContain('PRUEBA SRI');

    const unsigned = buildInvoiceXml({
      environment: '1',
      accessKey: '0712202601179001691900110010010000000011234567810',
      establishment: '001',
      emissionPoint: '001',
      sequential: '000000001',
      issueDate: '2026-12-07',
      company: {
        ruc: '1790016919001',
        legalName: 'IMPORTADORA PRUEBA S.A.',
        mainAddress: 'Quito',
        accountingRequired: true,
      },
      buyer: { name: 'CONSUMIDOR FINAL' },
      lines: [
        { code: 'A', description: 'Prod', quantity: 1, unitPrice: 10, discount: 0, subtotal: 10, taxRate: 0, taxAmount: 0 },
      ],
      payments: [{ sriCode: '01', amount: 10 }],
    });

    const signed = signSriXml(unsigned, dec, 'clave123');
    expect(signed).toContain('<ds:Signature');
    expect(signed).toContain('<etsi:SignedProperties');
    expect(signed).toContain('<ds:SignatureValue');
    expect(signed.trim().endsWith('</factura>')).toBe(true);
  });
});
