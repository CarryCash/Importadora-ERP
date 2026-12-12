import * as crypto from 'node:crypto';
import * as forge from 'node-forge';
import { BadRequestException } from '@nestjs/common';

export interface P12Metadata {
  subject: string;
  issuer: string;
  serial: string;
  validFrom: Date;
  validTo: Date;
}

function masterKey(): Buffer {
  const secret = process.env.SRI_CERT_SECRET || process.env.JWT_SECRET || 'importadora-erp-dev-secret';
  return crypto.createHash('sha256').update(`sri:${secret}`).digest();
}

export function encryptData(plain: Buffer | string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const buf = typeof plain === 'string' ? Buffer.from(plain, 'utf8') : plain;
  const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

export function decryptData(encoded: string): Buffer {
  const raw = Buffer.from(encoded, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const data = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function readP12(p12Buffer: Buffer, password: string) {
  try {
    const der = forge.util.createBuffer(p12Buffer.toString('binary'));
    const asn1 = forge.asn1.fromDer(der);
    const p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
    const keyBags =
      p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? [];
    const rawKeyBags = p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [];
    const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];

    const keyBag = keyBags[0] ?? rawKeyBags[0];
    if (!keyBag?.key) throw new Error('No se encontró llave privada en el archivo .p12.');

    // Elegir el certificado que coincide con la llave privada (en firmas de Ecuador suelen venir certificados de CA en la cadena).
    const privateKey = keyBag.key as forge.pki.rsa.PrivateKey;
    const certs = certBags.map((b) => b.cert).filter((c): c is forge.pki.Certificate => Boolean(c));
    if (!certs.length) throw new Error('No se encontró certificado X.509 en el archivo .p12.');

    const pubN = (privateKey as any).n?.toString?.(16);
    const matched = certs.find((c) => (c.publicKey as any)?.n?.toString?.(16) === pubN) ?? certs[0];

    return { privateKey, cert: matched };
  } catch (err) {
    throw new BadRequestException(
      err instanceof BadRequestException
        ? err.message
        : `No se pudo abrir el certificado .p12 (verifica el archivo y la contraseña): ${(err as Error).message}`,
    );
  }
}

export function inspectP12(p12Buffer: Buffer, password: string): P12Metadata {
  const { cert } = readP12(p12Buffer, password);
  const formatAttrs = (attrs: forge.pki.CertificateField[]) =>
    attrs.map((a) => `${a.shortName || a.name}=${a.value}`).join(', ');
  return {
    subject: formatAttrs(cert.subject.attributes),
    issuer: formatAttrs(cert.issuer.attributes),
    serial: cert.serialNumber,
    validFrom: cert.validity.notBefore,
    validTo: cert.validity.notAfter,
  };
}

const sha1Base64 = (text: string) =>
  crypto.createHash('sha1').update(Buffer.from(text, 'utf8')).digest('base64');

const wrap64 = (b64: string) => b64.replace(/(.{76})/g, '$1\n');

const NS_DS = 'xmlns:ds="http://www.w3.org/2000/09/xmldsig#"';
const NS_ETSI = 'xmlns:etsi="http://uri.etsi.org/01903/v1.3.2#"';

/**
 * Elemento vacío escrito como apertura + cierre: el SRI valida con C14N, que expande `<x/>` a `<x></x>`;
 * si se escribe en forma corta, la huella calculada aquí no coincide con la del validador.
 */
const alg = (tag: string, algorithm: string) => `<ds:${tag} Algorithm="${algorithm}"></ds:${tag}>`;
const SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';

/** Hora local de Ecuador (UTC-5, sin horario de verano) con su zona: 2026-12-09T12:30:00-05:00. */
export function ecuadorTimestamp(date: Date): string {
  return new Date(date.getTime() - 5 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, '-05:00');
}

/**
 * Firma XML en formato XAdES-BES Enveloped compatible con los comprobantes electrónicos del SRI Ecuador.
 */
export function signSriXml(xml: string, p12Buffer: Buffer, password: string): string {
  const { privateKey, cert } = readP12(p12Buffer, password);

  const rootMatch = xml.match(/<(factura|notaCredito)\b[^>]*>/);
  if (!rootMatch) throw new BadRequestException('XML de comprobante no reconocido para firmar.');
  const rootTag = rootMatch[1];
  const closingTag = `</${rootTag}>`;
  const closeIdx = xml.lastIndexOf(closingTag);
  if (closeIdx < 0) throw new BadRequestException('XML mal formado.');

  const docNoDecl = xml.replace(/^<\?xml[^?]*\?>\s*/i, '').trim();
  const digestComprobante = sha1Base64(docNoDecl);

  const derCertBytes = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  const certB64 = Buffer.from(derCertBytes, 'binary').toString('base64');
  const certDigest = crypto.createHash('sha1').update(Buffer.from(derCertBytes, 'binary')).digest('base64');
  const issuerName = cert.issuer.attributes
    .slice()
    .reverse()
    .map((a) => `${a.shortName || a.name}=${a.value}`)
    .join(',');
  const serialDecimal = BigInt(`0x${cert.serialNumber}`).toString(10);

  const pubKey = cert.publicKey as forge.pki.rsa.PublicKey;
  const modulusB64 = Buffer.from(pubKey.n.toByteArray()).toString('base64');
  const exponentB64 = Buffer.from(pubKey.e.toByteArray()).toString('base64');

  const sigId = `Signature${crypto.randomInt(100000, 999999)}`;
  const signedPropsId = `${sigId}-SignedProperties`;
  const keyInfoId = `Certificate${crypto.randomInt(100000, 999999)}`;
  const signedInfoId = `Signature-SignedInfo${crypto.randomInt(100000, 999999)}`;
  const refPropsId = `SignedPropertiesID${crypto.randomInt(100000, 999999)}`;
  const refDocId = `Reference-ID-${crypto.randomInt(100000, 999999)}`;
  const objectId = `${sigId}-Object`;
  const signingTime = ecuadorTimestamp(new Date());

  const signedProperties =
    `<etsi:SignedProperties xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:etsi="http://uri.etsi.org/01903/v1.3.2#" Id="${signedPropsId}">` +
    `<etsi:SignedSignatureProperties>` +
    `<etsi:SigningTime>${signingTime}</etsi:SigningTime>` +
    `<etsi:SigningCertificate><etsi:Cert><etsi:CertDigest>` +
    alg('DigestMethod', SHA1) +
    `<ds:DigestValue>${certDigest}</ds:DigestValue>` +
    `</etsi:CertDigest><etsi:IssuerSerial>` +
    `<ds:X509IssuerName>${issuerName}</ds:X509IssuerName>` +
    `<ds:X509SerialNumber>${serialDecimal}</ds:X509SerialNumber>` +
    `</etsi:IssuerSerial></etsi:Cert></etsi:SigningCertificate>` +
    `</etsi:SignedSignatureProperties>` +
    `<etsi:SignedDataObjectProperties><etsi:DataObjectFormat ObjectReference="#${refDocId}">` +
    `<etsi:Description>contenido comprobante</etsi:Description><etsi:MimeType>text/xml</etsi:MimeType>` +
    `</etsi:DataObjectFormat></etsi:SignedDataObjectProperties>` +
    `</etsi:SignedProperties>`;

  const digestProps = sha1Base64(signedProperties);

  const keyInfo =
    `<ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Id="${keyInfoId}">` +
    `<ds:X509Data><ds:X509Certificate>\n${wrap64(certB64)}\n</ds:X509Certificate></ds:X509Data>` +
    `<ds:KeyValue><ds:RSAKeyValue><ds:Modulus>\n${wrap64(modulusB64)}\n</ds:Modulus><ds:Exponent>${exponentB64}</ds:Exponent></ds:RSAKeyValue></ds:KeyValue>` +
    `</ds:KeyInfo>`;

  // En C14N inclusiva el KeyInfo hereda xmlns:etsi del ds:Signature que lo contiene.
  const digestKeyInfo = sha1Base64(keyInfo.replace(`<ds:KeyInfo ${NS_DS}`, `<ds:KeyInfo ${NS_DS} ${NS_ETSI}`));

  const signedInfo =
    `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:etsi="http://uri.etsi.org/01903/v1.3.2#" Id="${signedInfoId}">` +
    alg('CanonicalizationMethod', 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315') +
    alg('SignatureMethod', 'http://www.w3.org/2000/09/xmldsig#rsa-sha1') +
    `<ds:Reference Id="${refPropsId}" Type="http://uri.etsi.org/01903#SignedProperties" URI="#${signedPropsId}">` +
    alg('DigestMethod', SHA1) +
    `<ds:DigestValue>${digestProps}</ds:DigestValue>` +
    `</ds:Reference>` +
    `<ds:Reference URI="#${keyInfoId}">` +
    alg('DigestMethod', SHA1) +
    `<ds:DigestValue>${digestKeyInfo}</ds:DigestValue>` +
    `</ds:Reference>` +
    `<ds:Reference Id="${refDocId}" URI="#comprobante">` +
    `<ds:Transforms>${alg('Transform', 'http://www.w3.org/2000/09/xmldsig#enveloped-signature')}</ds:Transforms>` +
    alg('DigestMethod', SHA1) +
    `<ds:DigestValue>${digestComprobante}</ds:DigestValue>` +
    `</ds:Reference>` +
    `</ds:SignedInfo>`;

  const md = forge.md.sha1.create();
  md.update(signedInfo, 'utf8');
  const sigBytes = privateKey.sign(md);
  const sigValue = Buffer.from(sigBytes, 'binary').toString('base64');

  const signatureBlock =
    `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:etsi="http://uri.etsi.org/01903/v1.3.2#" Id="${sigId}">\n` +
    `${signedInfo}\n` +
    `<ds:SignatureValue Id="SignatureValue${crypto.randomInt(100000, 999999)}">\n${wrap64(sigValue)}\n</ds:SignatureValue>\n` +
    `${keyInfo}\n` +
    `<ds:Object Id="${objectId}"><etsi:QualifyingProperties Target="#${sigId}">${signedProperties}</etsi:QualifyingProperties></ds:Object>\n` +
    `</ds:Signature>`;

  // Sin texto extra alrededor: la transformación enveloped quita solo la firma y el resto debe quedar idéntico.
  return `${xml.slice(0, closeIdx)}${signatureBlock}${xml.slice(closeIdx)}`;
}
