# Datáfono integrado al POS (D67)

Estado: **fase 1 implementada** (2026-12-07): base completa con el simulador. El propietario aprobó el diseño y eligió trabajar con **Datafast y Medianet**. Sus drivers (`agent/card.js`) esperan el protocolo técnico de cada adquirente (§8); mientras tanto responden «no integrado» y la caja usa el registro manual con supervisor. Detalle de lo hecho en `docs/DECISIONS.md` (D67).

## 1. Objetivo

Cobrar con tarjeta como en un supermercado:

1. El cajero elige «Tarjeta».
2. El POS manda el monto exacto al datáfono.
3. El cliente acerca o inserta la tarjeta y pone su PIN si hace falta.
4. El datáfono responde solo.
5. Con la respuesta «aprobada», el POS guarda autorización, referencia, lote, marca y últimos 4 dígitos, y cierra la venta (factura electrónica e impresión).

Qué cambia frente a hoy:

- El cajero no escribe nada.
- Se acaba el formulario manual de D52 (marca, últimos 4, autorización, lote).
- El número completo de la tarjeta nunca pasa por el ERP: lo lee y lo cifra el datáfono (PCI).

## 2. Cómo está hoy y qué se reutiliza

| Pieza | Hoy | Con datáfono |
|---|---|---|
| Agente local `agent/pos-agent.js` (D62) | HTTP en 127.0.0.1, pase HMAC por caja, orígenes permitidos; `/print`, `/drawer`, `/scale` | Se agregan `/card/*` y un **driver** por proveedor. El cajero y el navegador nunca hablan directo con el datáfono. |
| Configuración por caja (`pos_devices.config`, Cajas → Dispositivos) | Impresora, cajón y balanza | Se agrega el bloque `card_terminal`: proveedor, conexión (USB/serie/LAN), puerto o IP, código de comercio y terminal, y modo pruebas o producción. |
| `sale_payments` | Ya guarda `card_brand`, `card_last4`, `authorization_code`, `card_batch` y `reference` | Se agrega el enlace al intento de pago y el origen (`integrated`, `manual_contingency`). |
| Anulaciones (`pos_void_requests.card_reversal_reference`) | La referencia del reverso se escribe a mano | El agente manda la anulación al datáfono y se guarda su respuesta. |
| Impresión del ticket (`/print` con bloques ESC/POS) | Imprime el ticket | Imprime también el voucher con el texto que devuelve el datáfono: copia del cliente y, si aplica, la del comercio. |

## 3. Flujo propuesto

```
Navegador (POS)          Backend ERP                    Agente local             Datáfono
     │ 1. Cobrar tarjeta $X     │                              │                        │
     ├────────────────────────▶ │ crea card_payment_intent     │                        │
     │                          │ (pending, id = clave única)  │                        │
     │ ◀────── intent + pase ───┤                              │                        │
     │ 2. POST /card/sale {intent, monto}  ───────────────────▶│ driver.sale()  ───────▶│ cliente acerca tarjeta
     │                          │                              │ ◀──── respuesta ───────┤
     │                          │ ◀── 3. resultado firmado ────┤ (lo envía el agente,   │
     │                          │     (HMAC del dispositivo)   │  no el navegador)      │
     │ ◀── 4. estado del intent ┤ approved / declined / ...    │                        │
     │ 5. si approved: cerrar venta (el backend exige intent aprobado y del mismo monto)│
```

Puntos clave:

- **Confirmación real.** El backend solo acepta un pago con tarjeta si hay un `card_payment_intent` aprobado. El agente reporta ese intento firmado con el secreto del dispositivo. El navegador no puede inventar una aprobación.
- **Idempotencia.** Cada intento lleva un id único que se envía al datáfono como referencia del comercio. Así, si se corta la luz o la red a mitad del cobro, el agente puede preguntar «¿qué pasó con la última transacción?» y recuperar el resultado sin cobrar dos veces.
- **Estados:** `pending`, `waiting_card`, `approved`, `declined`, `cancelled` (el cliente o el cajero cancelaron), `error` (comunicación), `unknown` (no se sabe; se resuelve con la consulta de última transacción antes de reintentar), `reversed` y `voided`.
- **Rechazo o cancelación:** la venta queda abierta. El cajero puede reintentar, cambiar de medio de pago o dejarla en espera.
- **Reverso automático:** si la venta no se pudo cerrar después de una aprobación (falla del backend o del stock), el sistema manda el reverso o la anulación al datáfono y deja constancia.
- **Anulación posterior** (mismo día, antes del cierre de lote): sale desde la solicitud de anulación con aprobación del supervisor. El agente la envía al datáfono. Si el lote ya cerró, va como devolución o reembolso según la regla del adquirente.
- **Cierre de lote:** se lanza desde el POS al cerrar el turno o desde el ERP, y se concilia contra las ventas con tarjeta del día.

## 4. Contingencia manual

Si el datáfono no funciona, el cajero puede usar el formulario manual de hoy, pero solo así:

- con **clave de supervisor** (igual que el fondo a ciegas, D64) y un motivo;
- dejando un registro de quién, cuándo, cuánto y por qué;
- con la venta marcada «tarjeta manual» en los reportes de caja.

En ese caso el cobro se hace en un datáfono aparte y el voucher en papel se adjunta. Un parámetro por empresa decide si se permite o no.

## 5. Simulador

Es un driver `simulator` del agente, solo para pruebas. El POS muestra una franja «MODO SIMULADOR».

Responde según el monto, por ejemplo:

| Centavos del monto | Respuesta |
|---|---|
| .00 | Aprobada |
| .51 | Rechazada |
| .52 | Cancelada |
| .53 | Sin comunicación |
| .54 | Respuesta perdida (prueba la recuperación) |

El backend no acepta aprobaciones del simulador en una caja configurada en producción.

## 6. Comprobantes

- **Cliente:** recibe la factura electrónica (RIDE impreso y por correo) y el voucher que devuelve el datáfono.
- **Comercio:** su copia solo cuando el adquirente la exige (por ejemplo, firma con banda o chip sin PIN). Con contactless o PIN no se pide firma.
- **Dependencia:** el paso 6 (factura electrónica autorizada por el SRI) llega con la etapa SRI de factura electrónica, que sigue pendiente. Mientras tanto se imprime el ticket actual más el voucher.

## 7. Proveedores en Ecuador

| Proveedor | Qué ofrece para cajas | Notas |
|---|---|---|
| **Datafast** (Visa, Mastercard, Diners, Discover; bancos Pichincha, Guayaquil, Pacífico, etc.) | **DataPOS** (gratuito, conecta la caja con el datáfono y concilia) y modo **Pinpad** integrado | El más usado. En modo Pinpad el comercio imprime el voucher y debe generar un archivo unificado de transacciones. El protocolo se pide al área comercial o de integraciones. |
| **Medianet** (adquirente de Banco Bolivariano, Banco Internacional y Produbanco) | **PIN PAD / IPOS** para POS integrado y Mini POS | Hay integradores locales que ya lo conectan, por ejemplo CEOSSOLUCIONES. La afiliación se hace por el banco. |
| Kushki, Payphone, Deuna | Pasarelas web, enlaces de pago, QR y «tap on phone» | No tienen documentación pública de datáfono para caja. Servirían para QR o pagos en línea, no para este flujo. |

Decisión del propietario: trabajar con **los dos**. Una caja puede tener un datáfono de cada uno; el cajero elige en cuál cobrar (por ejemplo, el diferido con intereses de una tarjeta va por el adquirente de su banco). Cada driver es independiente: hay que pedir la documentación del §8 a Datafast y a Medianet por separado.

## 8. Documentación técnica que hay que pedir al proveedor

1. **Protocolo o SDK de integración caja–pinpad**: manual de mensajes, DLL u OCX, servicio local o API. Confirmar si funciona en Windows o con Node, o si hay que envolverlo.
2. **Conexión física**: USB-serie, RS-232, LAN o Wi-Fi. Modelos de equipo (Ingenico, Verifone, PAX…) y drivers.
3. **Mensajes y campos** de venta, venta con diferido o cuotas (corriente, diferido con o sin interés, meses), anulación, reverso, consulta de última transacción, cierre de lote y reimpresión.
4. **Códigos de respuesta**: aprobada, rechazada (con motivos), timeout y cancelada por el cliente.
5. **Campos que devuelve**: autorización, referencia, lote, marca, BIN o últimos 4, tipo crédito o débito, adquirente y texto del voucher.
6. **Ambiente de pruebas**: equipo de pruebas, tarjetas de prueba y casos de certificación.
7. **Certificación**: proceso, plazos y costos para homologar nuestro software.
8. **Seguridad**: cifrado (P2PE o DUKPT), requisitos PCI para el comercio, llaves y cómo se cargan.
9. **Reglas del voucher**: copias, firma, leyendas obligatorias y si el texto lo da el equipo o lo arma la caja.
10. **Conciliación**: formato del archivo unificado de transacciones, liquidaciones, comisiones y plazos de acreditación.
11. **IVA e impuestos en el mensaje**: si el adquirente pide base 0 %, base gravada, IVA y propina por separado (Datafast lo exige en algunos modos).
12. **Comercial**: comisión, alquiler del equipo, soporte y contrato de integrador.

## 9. Fases de implementación (cuando se apruebe)

1. **Base**: intentos de pago en el backend, contingencia manual con supervisor, simulador en el agente, pantalla «Acerque la tarjeta» en el POS, configuración por caja y reportes. Se puede hacer ya, sin el proveedor.
2. **Driver real**: cuando lleguen el protocolo y el equipo de pruebas del adquirente elegido. Incluye certificación.
3. **Lote y conciliación**: cierre de lote, archivo de transacciones y cruce con Finanzas.
4. **Factura electrónica**: lo resuelve la etapa SRI.

## Fuentes

- Datafast, soluciones integrales: https://www.datafast.com.ec/Productos/SolucionesIntegrales
- Medianet, dispositivos y preguntas frecuentes: https://www.medianet.com.ec/productos_dispositivos.php · https://medianet.com.ec/faqs.php
- Integrador con PinPad Medianet: https://ceossoluciones.com/index.php/project/glavrida-for-amet
- POS con Datafast y Medianet: https://zencillo.com/en/zencillo-pos-mobile/
- Comparativa de pasarelas: https://codegea.com/datafast-vs-payphone-vs-kushki-que-pasarela-elegir-en-ecuador
