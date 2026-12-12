import { parseAuthorization, parseReception } from './sri-soap.client';
import { ecuadorTimestamp } from './p12-signer';

const reception = (estado: string, mensajes = '') => `<soap:Envelope><soap:Body><ns2:validarComprobanteResponse>
<RespuestaRecepcionComprobante><estado>${estado}</estado><comprobantes><comprobante><claveAcceso>123</claveAcceso>
<mensajes>${mensajes}</mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante>
</ns2:validarComprobanteResponse></soap:Body></soap:Envelope>`;
const mensaje = (id: string, texto: string) =>
  `<mensaje><identificador>${id}</identificador><mensaje>${texto}</mensaje><tipo>ERROR</tipo></mensaje>`;

describe('respuestas del SRI', () => {
  it('RECIBIDA pasa a consultar la autorización', () => {
    expect(parseReception(reception('RECIBIDA')).received).toBe(true);
  });

  it('clave ya registrada (43) o en procesamiento (70) no se marca como devuelta', () => {
    expect(parseReception(reception('DEVUELTA', mensaje('43', 'CLAVE ACCESO REGISTRADA'))).received).toBe(true);
    expect(parseReception(reception('DEVUELTA', mensaje('70', 'CLAVE DE ACCESO EN PROCESAMIENTO'))).received).toBe(true);
  });

  it('DEVUELTA por error de datos queda como devuelta con el mensaje del SRI', () => {
    const r = parseReception(reception('DEVUELTA', mensaje('35', 'ARCHIVO NO CUMPLE ESTRUCTURA XML')));
    expect(r.received).toBe(false);
    expect(r.returned?.state).toBe('returned');
    expect(r.returned?.messages[0]).toMatchObject({ code: '35', message: 'ARCHIVO NO CUMPLE ESTRUCTURA XML' });
  });

  it('autorización: autorizado, no autorizado y sin registro', () => {
    const wrap = (inner: string) =>
      `<ns2:autorizacionComprobanteResponse><RespuestaAutorizacionComprobante><claveAccesoConsultada>1</claveAccesoConsultada>${inner}</RespuestaAutorizacionComprobante></ns2:autorizacionComprobanteResponse>`;
    const ok = parseAuthorization(
      wrap('<numeroComprobantes>1</numeroComprobantes><autorizaciones><autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>0912</numeroAutorizacion><fechaAutorizacion>2026-12-09T12:00:00-05:00</fechaAutorizacion><mensajes/></autorizacion></autorizaciones>'),
    );
    expect(ok).toMatchObject({ state: 'authorized', authorizationNumber: '0912' });

    const no = parseAuthorization(
      wrap(`<numeroComprobantes>1</numeroComprobantes><autorizaciones><autorizacion><estado>NO AUTORIZADO</estado><mensajes>${mensaje('39', 'FIRMA INVALIDA')}</mensajes></autorizacion></autorizaciones>`),
    );
    expect(no.state).toBe('rejected');
    expect(no.messages[0].code).toBe('39');

    expect(parseAuthorization(wrap('<numeroComprobantes>0</numeroComprobantes><autorizaciones/>')).state).toBe('not_found');
  });

  it('la hora de la firma es la hora local de Ecuador', () => {
    expect(ecuadorTimestamp(new Date('2026-12-09T17:30:05.123Z'))).toBe('2026-12-09T12:30:05-05:00');
  });
});
