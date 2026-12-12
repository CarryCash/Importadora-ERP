import * as crypto from 'node:crypto';
import * as forge from 'node-forge';
import { signSriXml } from './p12-signer';
import { buildAccessKey, buildInvoiceXml } from './xml-builder';

/**
 * El SRI valida la firma XAdES con C14N inclusiva. Estas pruebas cuidan las reglas que, si se rompen,
 * hacen que el SRI rechace TODOS los comprobantes con «FIRMA INVÁLIDA» (validado aparte con el verificador
 * de firmas XML de Java el 2026-12-09).
 */

const NS_DS = 'xmlns:ds="http://www.w3.org/2000/09/xmldsig#"';
const NS_ETSI = 'xmlns:etsi="http://uri.etsi.org/01903/v1.3.2#"';
const sha1 = (s: string) => crypto.createHash('sha1').update(Buffer.from(s, 'utf8')).digest('base64');

function testP12(password: string) {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '0a1b2c3d';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const attrs = [{ shortName: 'CN', value: 'PRUEBA FIRMA' }, { shortName: 'C', value: 'EC' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' });
  return { p12: Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary'), publicKey: keys.publicKey };
}

function sampleInvoice(description: string) {
  const accessKey = buildAccessKey({
    issueDate: '2026-12-09', docType: '01', ruc: '1790012345001', environment: '1',
    establishment: '001', emissionPoint: '001', sequential: '000000001', numericCode: '12345678',
  });
  return buildInvoiceXml({
    environment: '1', accessKey, establishment: '001', emissionPoint: '001', sequential: '000000001',
    issueDate: '2026-12-09',
    company: { ruc: '1790012345001', legalName: 'IMPORTADORA PRUEBA S.A.', mainAddress: 'Quito', accountingRequired: true },
    buyer: { name: 'CONSUMIDOR FINAL' },
    lines: [{ code: 'A1', description, quantity: 1, unitPrice: 10, discount: 0, subtotal: 10, taxRate: 15, taxAmount: 1.5 }],
    payments: [{ sriCode: '01', amount: 11.5 }],
  });
}

const between = (xml: string, open: string, close: string) => {
  const start = xml.indexOf(open);
  const end = xml.indexOf(close, start);
  return xml.slice(start, end + close.length);
};
const digestFor = (signedInfo: string, uri: string) =>
  signedInfo.match(new RegExp(`URI="${uri}">[\\s\\S]*?<ds:DigestValue>([^<]+)</ds:DigestValue>`))![1];

describe('signSriXml (XAdES-BES para el SRI)', () => {
  const password = 'clave123';
  const { p12, publicKey } = testP12(password);

  it.each([
    ['texto simple', 'Tornillo galvanizado'],
    ['comillas y apóstrofo', 'Tubo PVC 1/2" de Juan\'s & Cía <rojo>'],
  ])('firma coherente con C14N: %s', (_, description) => {
    const xml = sampleInvoice(description);
    const signed = signSriXml(xml, p12, password);

    // Comillas literales en texto (C14N no las escapa); &, < y > sí van escapados.
    expect(xml).not.toMatch(/&quot;|&apos;/);
    if (description.includes('"')) expect(xml).toContain('1/2" de Juan\'s &amp; Cía &lt;rojo&gt;');

    // C14N expande los elementos vacíos: dentro de la firma no puede haber etiquetas cortas.
    const signature = between(signed, '<ds:Signature ', '</ds:Signature>');
    expect(signature).not.toMatch(/<[^>]+\/>/);

    // Enveloped: quitar la firma debe devolver exactamente el XML original.
    expect(signed.replace(signature, '')).toBe(xml);

    const signedInfo = between(signed, '<ds:SignedInfo ', '</ds:SignedInfo>');
    const docNoDecl = xml.replace(/^<\?xml[^?]*\?>\s*/i, '');
    expect(digestFor(signedInfo, '#comprobante')).toBe(sha1(docNoDecl));

    // KeyInfo y SignedProperties se canonizan con los dos namespaces heredados del ds:Signature.
    const keyInfo = between(signed, '<ds:KeyInfo ', '</ds:KeyInfo>');
    const keyInfoId = keyInfo.match(/Id="([^"]+)"/)![1];
    expect(digestFor(signedInfo, `#${keyInfoId}`)).toBe(sha1(keyInfo.replace(`<ds:KeyInfo ${NS_DS}`, `<ds:KeyInfo ${NS_DS} ${NS_ETSI}`)));

    const props = between(signed, '<etsi:SignedProperties ', '</etsi:SignedProperties>');
    expect(props.startsWith(`<etsi:SignedProperties ${NS_DS} ${NS_ETSI} `)).toBe(true);
    const propsId = props.match(/Id="([^"]+)"/)![1];
    expect(digestFor(signedInfo, `#${propsId}`)).toBe(sha1(props));

    // El valor de firma verifica sobre el SignedInfo tal como queda en el documento.
    expect(signedInfo.startsWith(`<ds:SignedInfo ${NS_DS} ${NS_ETSI} `)).toBe(true);
    const sigValue = signed.match(/<ds:SignatureValue[^>]*>([\s\S]*?)<\/ds:SignatureValue>/)![1].replace(/\s+/g, '');
    const md = forge.md.sha1.create();
    md.update(signedInfo, 'utf8');
    expect(publicKey.verify(md.digest().bytes(), Buffer.from(sigValue, 'base64').toString('binary'))).toBe(true);
  });
});
