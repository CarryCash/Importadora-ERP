const ENDPOINTS = {
  test: {
    reception: 'https://celcer.sri.gob.ec/comprobantes-electronicos-ws/RecepcionComprobantesOffline',
    authorization: 'https://celcer.sri.gob.ec/comprobantes-electronicos-ws/AutorizacionComprobantesOffline',
  },
  production: {
    reception: 'https://cel.sri.gob.ec/comprobantes-electronicos-ws/RecepcionComprobantesOffline',
    authorization: 'https://cel.sri.gob.ec/comprobantes-electronicos-ws/AutorizacionComprobantesOffline',
  },
} as const;

export type SriEnvironment = keyof typeof ENDPOINTS;
export type SriMessage = { code?: string; type?: string; message: string; info?: string };

/**
 * - authorized: AUTORIZADO.
 * - rejected: NO AUTORIZADO. La clave de acceso ya quedó usada; para corregir hay que generar una clave nueva.
 * - returned: DEVUELTA en recepción. El SRI no registró la clave; se corrige y se reenvía con la misma clave.
 * - sent: recibido y aún en procesamiento.
 * - not_found: el SRI no tiene ningún comprobante con esa clave (solo en consultas).
 */
export interface SriWsResult {
  state: 'authorized' | 'rejected' | 'returned' | 'sent' | 'not_found';
  authorizationNumber?: string;
  authorizedAt?: string;
  messages: SriMessage[];
}

/** Recepción: la clave ya está registrada (un envío anterior llegó aunque no recibimos la respuesta). */
const CODE_KEY_REGISTERED = '43';
/** Recepción: clave de acceso en procesamiento. */
const CODE_IN_PROCESS = '70';

function tagValue(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<(?:[a-z0-9_]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_]+:)?${tag}>`, 'i'));
  return m?.[1]?.trim();
}

/**
 * El SRI anida etiquetas con el mismo nombre:
 * <mensaje><identificador>43</identificador><mensaje>CLAVE ACCESO REGISTRADA</mensaje><tipo>ERROR</tipo></mensaje>
 * Por eso cada mensaje se toma desde su <identificador> hasta el siguiente.
 */
export function extractMessages(xml: string): SriMessage[] {
  const out: SriMessage[] = [];
  const parts = xml.split(/<(?:[a-z0-9_]+:)?identificador\b[^>]*>/i).slice(1);
  for (const part of parts) {
    const code = part.slice(0, part.search(/<\//)).trim();
    const message = tagValue(part, 'mensaje');
    if (!message) continue;
    out.push({
      code: code || undefined,
      type: tagValue(part, 'tipo'),
      message,
      info: tagValue(part, 'informacionAdicional'),
    });
  }
  return out;
}

async function soapPost(url: string, body: string): Promise<string> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok && !text.includes('estado') && !text.includes('numeroComprobantes')) {
    throw new Error(`SRI respondió HTTP ${res.status}`);
  }
  return text;
}

/** Interpreta la respuesta de recepción (validarComprobante). Exportada para pruebas. */
export function parseReception(xml: string): { received: boolean; returned?: SriWsResult } {
  const state = (tagValue(xml, 'estado') || '').toUpperCase();
  const messages = extractMessages(xml);
  if (state === 'RECIBIDA') return { received: true };
  // Ya registrada o en procesamiento: el SRI la tiene; hay que consultar la autorización, no marcarla como devuelta.
  if (messages.some((m) => m.code === CODE_KEY_REGISTERED || m.code === CODE_IN_PROCESS)) return { received: true };
  return {
    received: false,
    returned: {
      state: 'returned',
      messages: messages.length ? messages : [{ message: `Estado recepción SRI: ${state || 'SIN RESPUESTA'}` }],
    },
  };
}

/** Interpreta la respuesta de autorizacionComprobante. Exportada para pruebas. */
export function parseAuthorization(xml: string): SriWsResult {
  const count = tagValue(xml, 'numeroComprobantes');
  const hasAuthorization = /<(?:[a-z0-9_]+:)?autorizacion\b/i.test(xml);
  if (count === '0' || (!hasAuthorization && count !== undefined)) {
    return { state: 'not_found', messages: [{ message: 'El SRI no tiene registrado este comprobante.' }] };
  }
  const state = (tagValue(xml, 'estado') || '').toUpperCase();
  const messages = extractMessages(xml);
  if (state === 'AUTORIZADO') {
    return {
      state: 'authorized',
      authorizationNumber: tagValue(xml, 'numeroAutorizacion'),
      authorizedAt: tagValue(xml, 'fechaAutorizacion'),
      messages,
    };
  }
  if (state === 'NO AUTORIZADO' || state === 'RECHAZADA') {
    return { state: 'rejected', messages: messages.length ? messages : [{ message: `SRI: ${state}` }] };
  }
  return {
    state: 'sent',
    messages: messages.length ? messages : [{ message: `Enviado al SRI (estado: ${state || 'EN PROCESAMIENTO'}).` }],
  };
}

/** Consulta el estado de una clave de acceso sin reenviar el comprobante. */
export async function queryAuthorization(environment: SriEnvironment, accessKey: string): Promise<SriWsResult> {
  const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ec="http://ec.gob.sri.ws.autorizacion">
  <soapenv:Header/>
  <soapenv:Body>
    <ec:autorizacionComprobante>
      <claveAccesoComprobante>${accessKey}</claveAccesoComprobante>
    </ec:autorizacionComprobante>
  </soapenv:Body>
</soapenv:Envelope>`;
  const result = parseAuthorization(await soapPost(ENDPOINTS[environment].authorization, envelope));
  if (result.state === 'authorized' && !result.authorizationNumber) result.authorizationNumber = accessKey;
  return result;
}

/** Envía el comprobante firmado y consulta su autorización. */
export async function transmitToSri(
  environment: SriEnvironment,
  accessKey: string,
  signedXml: string,
): Promise<SriWsResult> {
  const xmlB64 = Buffer.from(signedXml, 'utf8').toString('base64');
  const receptionEnvelope = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ec="http://ec.gob.sri.ws.recepcion">
  <soapenv:Header/>
  <soapenv:Body>
    <ec:validarComprobante>
      <xml>${xmlB64}</xml>
    </ec:validarComprobante>
  </soapenv:Body>
</soapenv:Envelope>`;

  const reception = parseReception(await soapPost(ENDPOINTS[environment].reception, receptionEnvelope));
  if (!reception.received) return reception.returned!;

  await new Promise((r) => setTimeout(r, 1200));
  const auth = await queryAuthorization(environment, accessKey);
  // Recibido pero aún sin registro en autorización: sigue en procesamiento.
  if (auth.state === 'not_found') {
    return { state: 'sent', messages: [{ message: 'Recibido por el SRI; la autorización aún está en procesamiento.' }] };
  }
  return auth;
}
