# Integraciones por webhooks (D81)

El ERP **no ejecuta código de terceros**. Para conectar otro sistema (tienda en línea, CRM, WhatsApp, sistema del contador), el
administrador crea un **destino** en *Configuración → Integraciones*: un nombre, la dirección que recibe los avisos y los eventos
que le interesan. Cada vez que ocurre uno de esos eventos, el ERP envía un `POST` con los datos en JSON, firmado con el secreto
de ese destino.

## Eventos

| Evento | Cuándo | `data` |
| --- | --- | --- |
| `sale.created` | Venta registrada (caja, ERP o venta sin conexión al sincronizar) | venta, cliente, productos (`items`) y pagos (`payments`); sin costos |
| `sale.voided` | Venta anulada | igual que `sale.created`, con `status: "cancelled"`, `void_reason` |
| `sri.document.authorized` | El SRI autorizó un comprobante electrónico | tipo, número, clave de acceso, número de autorización |
| `customer.created` | Cliente nuevo | datos de contacto y si aceptó publicidad (`accepts_marketing`) |
| `payment.received` | Cobro de una cuenta por cobrar (oficina o caja) | cobro, documento, saldo que queda, cliente |
| `return.created` | Devolución en caja | devolución, venta original, cliente |
| `ping` | Botón «Probar» | mensaje de prueba |

Cuerpo de ejemplo:

```json
{
  "id": "6f1c…",                 // id del evento: el mismo en todos los destinos y reintentos
  "event": "sale.created",
  "created_at": "2026-12-13T15:04:05.000Z",
  "data": { "id": "…", "sale_number": "…", "total": 23, "items": [ … ], "payments": [ … ] }
}
```

## Cabeceras

| Cabecera | Contenido |
| --- | --- |
| `X-ERP-Event` | nombre del evento |
| `X-ERP-Event-Id` | id del evento (para no procesarlo dos veces) |
| `X-ERP-Delivery` | id del envío |
| `X-ERP-Timestamp` | segundos Unix del momento del envío |
| `X-ERP-Signature` | `v1=` + HMAC-SHA256 en hexadecimal de `"{timestamp}.{cuerpo}"` con el secreto |

## Verificar la firma (Node.js)

```js
const crypto = require('node:crypto');

function verify(secret, rawBody, headers) {
  const ts = headers['x-erp-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // más de 5 minutos: se rechaza
  const expected = 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const got = String(headers['x-erp-signature'] ?? '');
  return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}
```

Usa el cuerpo **tal como llegó** (sin volver a convertirlo a JSON) y compara en tiempo constante.

## Respuesta y reintentos

- Responde `2xx` en menos de **10 segundos**; procesa lo pesado después.
- Cualquier otra respuesta, una redirección o la falta de respuesta cuenta como fallo. Se reintenta a 1 min, 5 min, 15 min, 1 h y 6 h
  (unas 7 horas); después el envío queda *Fallido* y el administrador puede reintentarlo a mano desde el registro de envíos.
- Puede llegar el mismo evento más de una vez: usa `X-ERP-Event-Id` para ignorar repetidos.
- Tras 30 fallos seguidos el destino se apaga solo; se vuelve a activar desde la pantalla.

## Seguridad

- El secreto se guarda cifrado (AES-256-GCM) y se muestra una sola vez; «Renovar secreto» invalida el anterior al instante.
- En producción la dirección debe ser `https://` y no puede apuntar a la red interna, al propio equipo ni a direcciones de
  metadatos de la nube (se revisa al guardar y en cada envío, después de resolver el dominio). `WEBHOOKS_ALLOW_PRIVATE=on`
  lo permite para una red local de confianza. `WEBHOOKS_WORKER=off` apaga el envío en un servidor.
- El aviso se guarda en la misma transacción que la operación: si la venta se deshace, el aviso también; si el otro sistema está
  caído, la venta no se frena.
- Los envíos entregados se borran a los 30 días.
