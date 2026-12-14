# Servicio técnico — README

> Guía de la ventana **Servicio técnico** del ERP (decisiones D87, D88 y D89 en `docs/DECISIONS.md`). Versión 1.2 · 2026-12-13.
> Pensada para un local que vende y repara celulares: deja **pruebas con fecha y hora** de cómo llegó cada
> equipo y de lo que se encontró al abrirlo, para poder defenderse cuando un cliente reclama
> («hice display y ahora falla otra cosa»).

---

## 1. Para qué sirve

| Problema del local | Cómo lo resuelve la ventana |
|---|---|
| El cliente dice que el equipo «llegó bien» | Revisión al recibir (cada punto dice si se miró o se probó), fotos y constancia de quién recibió y cuándo |
| Al abrir aparece batería inflada o humedad en el pin | Hallazgo con fotos y hora, que **no se puede modificar ni borrar** |
| No hay constancia de que se avisó al cliente | «Aviso registrado» con quién, cuándo, a qué número y el PDF exacto que se envió; aparte, «Recepción confirmada» cuando el cliente responde |
| El cliente aprobó por chat y luego lo niega | Respuesta con medio (WhatsApp, en persona o llamada), precio autorizado y captura del chat |
| Reclamos de garantía | Acta de entrega con la garantía contada **desde la entrega** y su fecha de vencimiento |
| Buscar rápido un equipo | Código QR en la orden (solo abre la orden dentro del ERP) |

**Tres registros distintos** (no se confunden):

| Registro | Qué demuestra |
|---|---|
| Recepción | Cómo ingresó el equipo al local |
| Aprobación | Qué trabajo y qué precio autorizó el cliente |
| Entrega | Que el equipo fue retirado, por quién y en qué condiciones |

No se pide firma manuscrita: cada documento lleva una **constancia del registro** con la fecha, la hora y el responsable.

---

## 2. Cómo se enciende

1. **Configuración → Funciones** → encender **Servicio técnico** y guardar.
   En una instalación nueva, el tipo de negocio **«Celulares y servicio técnico»** ya la trae encendida.
2. Cerrar sesión y volver a entrar.
3. Aparece **Servicio técnico** en el menú, debajo de Productos.

**Quién puede usarla** (se cambia en Usuarios y permisos):

| Permiso | Qué permite | Por defecto |
|---|---|---|
| `repairs.read` | Ver órdenes, fotos y documentos | Administradores |
| `repairs.manage` | Recibir equipos, registrar hallazgos, cambiar estados, entregar y editar las condiciones | Administradores |

---

## 3. La lista de órdenes

Pantalla principal de **Servicio técnico**.

- **Tarjetas de resumen:** En el local · Esperando aprobación · Listos para retirar · Entregados.
- **Buscar:** por número de orden, nombre del cliente, WhatsApp, IMEI o modelo. Filtra mientras se escribe.
- **Escanear el QR:** con un lector de códigos (o escribiendo `OS-000123` y Enter) se abre la orden directamente.
- **Estado:** En el local, Esperando aprobación, Listos para retirar, Entregados, Devueltos o Todos.
- **Tabla:** orden y fecha, cliente y WhatsApp, equipo e IMEI, falla reportada y técnico, hallazgos, precio y estado.
- **Botones arriba:**
  - **Recibir equipo** — abre el formulario de recepción.
  - **Condiciones y garantía** — textos que se imprimen en la orden y en el acta (ver sección 8).

---

## 3 b. Recibir, cobrar y entregar en la Caja (reemplaza el papelito)

El equipo **se cobra con la factura de la venta**: no hay cobros sueltos ni facturas al cierre de caja.

**Recibir un equipo que se cobra** (botón **Servicio**, arriba en la pantalla de venta; solo con la función encendida):

1. Agregue a la venta lo que se cobra: el repuesto (*Display Samsung A12*, batería…) con su precio de la caja, o la **Revisión** si el técnico debe revisar primero. Un estuche o una mica que el cliente lleva aparte se venden normal.
2. Seleccione la línea y pulse **Servicio**. Marque las líneas que son del equipo (la seleccionada ya viene marcada).
3. **Equipo nuevo…**: el cliente de la venta, la marca y el modelo (adivinados del nombre del producto) y el trabajo vienen llenos; corrija si hace falta y escriba el problema. Si la venta es a *Consumidor final*, escriba el nombre.
4. Arriba queda el aviso «Servicio técnico: … se registra al cobrar» (*Cambiar* / *Quitar*). Cobre la venta normalmente (F9).
5. Al cerrar el ticket se abre la orden `OS-…` y se imprimen la **etiqueta del equipo** y el **comprobante del cliente**.

Si el cliente ya tiene un equipo en el local (por ejemplo, después de la revisión decide cambiar la pantalla), al pulsar **Servicio** aparecen sus equipos: elija uno y **Cobrar para OS-…**.

Si la venta se cobró pero el equipo no se pudo registrar, aparece un aviso con **Reintentar**.

Los descuentos se hacen en la venta (F8) y se facturan con el precio real.

**Valor del trabajo** — lo facturado al recibir cuenta como pagado. Si el técnico pone un valor mayor (por ejemplo revisión $3 y luego el arreglo cuesta $15), queda el saldo.

**Buscar** (*Más → Servicio técnico*) — se escanea la etiqueta o el comprobante, o se escribe el número (`OS-000123` o solo `123`), el nombre (sin importar tildes), el teléfono o el IMEI. Salen **todos los equipos del cliente**, agrupados, con su estado, lo que falta por hacer y el saldo. Al abrir uno se ve lo que registró el técnico, las **ventas** que lo pagan (las anuladas no cuentan) y se reimprimen los tickets.

**Cobrar saldo** — en la orden, escriba el valor (todo el saldo o un abono) y pulse **Agregar a la venta**: entra a la venta como una línea *Servicio técnico · Saldo OS-…* con el cliente de la orden. Cobre la venta; queda unida a la orden. Para esto el administrador elige una vez en el ERP (*Servicio técnico → Condiciones y garantía*) el **Producto para cobrar saldos en la Caja**: un producto de tipo *servicio*, por ejemplo «Servicio técnico».

**Entregar** — *Reparado* (solo si el técnico lo marcó «Listo para retirar» y sin saldo) o *Devolver sin reparar* (se queda con lo ya facturado; si hay que devolver dinero, se hace con *Devoluciones* sobre la venta). Queda quién retiró y la garantía corre desde ese momento.

**Recibir sin cobrar** — en la ventana de búsqueda, para garantías o presupuestos: se anota el equipo sin venta (valor estimado opcional).

Los productos de tipo **servicio** (revisión, mano de obra, servicio técnico) se venden sin stock. Una venta unida a una orden no se modifica ni se borra; las órdenes antiguas con cobros de la Caja (D89) los siguen mostrando.

**En el ERP** la orden aparece con la marca **Caja · revisar**. El técnico abre la orden y usa **Completar revisión al recibir**: revisión punto por punto (D88), IMEI, color, accesorios, cargador usado en las pruebas, observaciones y fotos. Se guarda una sola vez (después se corrige con «Corregir») y la orden pasa a *En diagnóstico*. En **Datos de la orden → Editar** se escribe **Queda por hacer** (por ejemplo «Llega la pantalla el jueves»), que la cajera ve cuando el cliente pregunta. Un equipo recibido en la Caja se entrega desde la Caja. En la orden, **Ventas de la Caja** muestra cada venta que la paga.

---

## 4. Recibir equipo

Formulario en 5 partes. Al guardar se crea la orden con número `OS-000001`, `OS-000002`, etc.

1. **Cliente**
   - Buscar por WhatsApp, nombre o cédula. Encuentra al cliente aunque el número se haya guardado con 0, +593 o espacios.
   - Si no existe: **«No está registrado: registrarlo»** → nombre, WhatsApp y cédula o RUC (opcional).
   - Se puede usar otro WhatsApp solo para esa orden.
2. **Equipo y falla** — tipo (celular, tablet, laptop, reloj u otro), marca, modelo, IMEI o serie (`*#06#`), color, accesorios que deja y la falla con las palabras del cliente.
   - **Nunca se pide ni se anota el PIN, patrón o contraseña** del equipo. Si hace falta para probarlo, el cliente lo ingresa en persona. El ERP rechaza textos como «clave: 1234».
3. **Revisión al recibir** — 13 puntos. Cada uno es *Bien*, *Con falla*, *No probado* o *No accesible sin abrir el equipo*; *Bien* y *Con falla* dicen además **cómo se revisó**: *Inspección visual* o *Prueba funcional*:

   | | | |
   |---|---|---|
   | Enciende | Pantalla | Táctil |
   | Vidrio sin roturas | Carcasa y tapa | Sin humedad visible |
   | Carga (pin) | Batería sin hinchazón | Cámaras |
   | Micrófono y parlantes | Botones | Señal, WiFi y Bluetooth |
   | Huella o reconocimiento facial | | |

   - Vidrio, carcasa, humedad y batería solo se pueden **mirar** sin abrir el equipo: quedan como inspección visual. «Sin humedad visible» no significa que no haya humedad adentro.
   - Botón **«No enciende»**: marca todo como *No probado*.
   - **Cargador, cable o accesorio usado en las pruebas** (por ejemplo «Cargador del local 25 W, cable USB-C»).
   - **Observaciones** (rayones, golpes, tornillos faltantes, si ya fue abierto).
   - **Fotos al recibir**: con la cámara de la PC o eligiendo archivos. Se reducen solas a unos 300 KB.
4. **Valores y técnico** — precio estimado, anticipo, días de garantía (por defecto 7, contados desde la entrega) y técnico asignado.
5. **Condiciones y privacidad** — se muestran las condiciones vigentes y el **aviso de privacidad** (quién trata los datos, para qué, con qué base, cuánto tiempo y cómo ejercer los derechos). Casilla **«Se informó al cliente el aviso de privacidad»**: queda registrado con la fecha y la versión del aviso. No hay firma.

Al guardar se abre la orden con el aviso para **imprimir la orden de recepción** y pegar el QR en el equipo.

---

## 5. Detalle de la orden

### Hallazgos y trabajos (columna principal)

Línea de tiempo con todo lo registrado, cada entrada con fecha, hora y quién la hizo:

| Tipo | Color | Qué es |
|---|---|---|
| Estado al recibir | Azul | Falla reportada, revisión y fotos de ingreso |
| Hallazgo | Naranja | Lo que se encontró al abrir (batería inflada, humedad, placa sulfatada…) |
| Trabajo realizado | Verde | Lo que se hizo al equipo |
| Respuesta del cliente | Azul | Aprobó o no, por qué medio, precio autorizado y captura |
| Corrección | Naranja (debajo del original) | Corrige un registro sin cambiarlo |
| Entrega | Gris | Entrega o devolución |

- **Registrar hallazgo:** título (con sugerencias), detalle y fotos. Por defecto **detiene la reparación** hasta que el cliente apruebe.
- **Registrar trabajo realizado:** por ejemplo «Cambio de pantalla y batería».
- **Agregar fotos** a cualquier registro (máximo 12 por registro). Clic en una foto para ampliarla: muestra quién la subió, la hora del servidor y su huella SHA-256.
- **Corregir** (en cada registro): si algo quedó mal, se agrega una **corrección** que aparece debajo del original. El original nunca cambia.
- **Avisar al cliente** (en cada hallazgo): abre el diálogo de aviso (ver abajo).

### Avisos al cliente

- **Registrar aviso**: medio (WhatsApp, llamada o en persona) y documento (orden de recepción, informe técnico o acta).
- Al registrar, el ERP **guarda el PDF exacto** que se envía, con su versión (v1, v2…) y su huella SHA-256, el número de destino, la hora y quién avisó.
- Con WhatsApp se descarga ese mismo PDF y se abre el chat con el mensaje escrito; se arrastra el PDF al chat y se envía.
- Queda como **«Aviso registrado»**: prueba que el local avisó, no que el cliente lo leyó.
- Cuando el cliente responde, llama o lo dice en persona: **«El cliente confirmó que lo recibió»** → queda **«Recepción confirmada»** con el detalle.
- **Agregar captura**: foto del chat como evidencia del aviso.

### Historial

Registro automático de todo lo que pasó: creación, fotos, hallazgos, avisos, aprobación, cambios de estado y de datos.

### Columna derecha

- **Siguiente paso** — botones según el estado:
  - Registrar respuesta del cliente: aprobó / no aprobó, **medio** (WhatsApp, en persona o llamada), **precio autorizado** (obligatorio si aprobó), qué respondió y la captura del chat.
  - Pasar a diagnóstico / a reparación / marcar listo para retirar (al marcar listo ofrece avisar por WhatsApp).
  - Entregar equipo reparado · Devolver sin reparar · Anular orden (pide el motivo).
- **Documentos** — imprimir o descargar en PDF la orden de recepción, el informe técnico y el acta de entrega; **Enviar documento al cliente**; lista **Enviados al cliente** con cada versión guardada.
- **Datos de la orden** — cliente, WhatsApp, equipo, IMEI, accesorios, técnico, precios, garantía y su vencimiento, aviso de privacidad, respuesta del cliente y entrega. **Editar** permite cambiar WhatsApp, técnico, precio estimado, anticipo y garantía mientras la orden esté abierta.
- **Otras órdenes del cliente o de este IMEI** — para ver si el equipo ya vino antes.

---

## 6. Estados de una orden

```
Recibido → En diagnóstico → Esperando aprobación → En reparación → Listo para retirar → Entregado
                                     │                                     │
                                     └── no aprobó ──→ Listo para retirar ─┴→ Devuelto sin reparar
Recibido / En diagnóstico → Anulado (con motivo)
```

- «En reparación» después de un hallazgo solo se alcanza **registrando la aprobación del cliente**.
- «Entregado» solo desde «Listo para retirar».
- Una orden entregada, devuelta o anulada ya no se puede editar.

---

## 7. Documentos en PDF

Todos llevan el nombre y RUC del local (y el logo si está configurado), un **código QR** con el número de orden y, al final, la **constancia del registro** (sin firmas manuscritas). Debajo de cada foto: hora del servidor, quién la subió y el inicio de su huella SHA-256.

| Documento | Contenido |
|---|---|
| **Orden de recepción** | Cliente y equipo, falla, revisión con cómo se revisó cada punto, cargador usado en las pruebas, fotos de ingreso, correcciones, precio, anticipo, garantía, condiciones, aviso de privacidad; constancia con quién recibió, cuándo y si se informó el aviso |
| **Informe técnico** | Hallazgos y trabajos con fecha, hora, técnico y fotos; correcciones; aprobación (resultado, medio, fecha, precio autorizado y captura); avisos al cliente con su estado |
| **Acta de entrega y garantía** | Trabajo realizado, hallazgos informados, fecha de entrega, quién retiró y quién entregó, precio final, anticipo, saldo, garantía y **fecha de vencimiento** (desde la entrega) con sus condiciones; avisos |

---

## 8. Condiciones y garantía

Se editan en **Servicio técnico → Condiciones y garantía**:

- **Condiciones del servicio** (una por línea). Por defecto incluyen: daños ocultos al abrir el equipo, fallas posteriores por humedad o golpes, la información del equipo, el plazo de 90 días para retirar y que el local no pide el PIN ni el patrón.
- **Días de garantía por defecto** (0 a 365; por defecto **7**). Se cuentan **desde la entrega**; la fecha de vencimiento se guarda aparte en la orden.
- **Qué cubre la garantía** (por defecto: solo la pieza cambiada y el trabajo; no cubre golpes, humedad, pantallas rotas ni equipos abiertos por otros).
- **Imprimir el código QR en los documentos** (encendido por defecto). Hoy el QR solo abre la orden dentro del ERP; se puede apagar. Cuando exista la página para el cliente, el QR llevará a esa página.
- **Logo**: el que se sube en *Configuración → Apariencia* sale en el encabezado de los PDF, a la izquierda del nombre. Un logo WEBP o SVG se convierte a PNG al subirlo (los que ya estaban en WEBP o SVG hay que volver a subirlos para que salgan en el PDF).
- **Trabajos rápidos de la Caja**: uno por línea (máximo 24); son los botones de la recepción en la Caja.
- **Aviso de privacidad**: `{empresa}`, `{ruc}` y `{contacto}` se reemplazan al imprimir. El contacto sale de *Configuración → Protección de datos* (o del correo o teléfono de la empresa).

Cada orden guarda las condiciones vigentes **el día en que se recibió**; cambiarlas después no altera órdenes anteriores.

---

## 9. Pruebas que no se pueden alterar

- **Hallazgos, correcciones, respuestas del cliente, fotos, avisos, documentos enviados e historial** no se pueden modificar ni borrar. Lo impide la propia base de datos, no solo la pantalla.
- Una corrección es siempre un registro nuevo que apunta al original.
- Las **órdenes no se borran**: se anulan con motivo.
- Cada foto guarda quién la subió, la hora del servidor, la orden y el registro al que pertenece, y su **huella SHA-256**. La huella permite comprobar que el archivo no cambió (mientras la huella original esté protegida, y lo está porque no se puede modificar); por sí sola no prueba cuándo se tomó la foto ni quién la tomó: eso lo dan la hora y el usuario del registro.

---

## 10. Dónde se guardan los datos

- Todo, incluidas las fotos y los PDF enviados, se guarda **dentro de la base de datos** del ERP.
- Por eso la **copia diaria** de *Configuración → Copias y nube* (OneDrive o Google Drive) los incluye. La copia queda fuera de Docker, en su propia carpeta: es independiente de la base.
- Las fotos se reducen en el navegador (máximo 1600 px, JPG, unos 300 KB) para que las copias no crezcan demasiado.
- **Cada copia se verifica** al crearla (huella SHA-256 guardada aparte y lectura completa del archivo) y, cada 7 días (configurable), se **prueba restaurarla** en una base aparte que luego se borra. Si una copia falla, está dañada, es vieja o la prueba falla, aparece en las **notificaciones** del administrador.

---

## 11. Lo que no hace (todavía)

| Tema | Hoy | Más adelante |
|---|---|---|
| Cobros | Recibido en la Caja: abono y saldo se cobran ahí y cuadran en el cierre. Recibido en el ERP: la orden solo anota el anticipo | — |
| WhatsApp | Se abre el chat y se adjunta el PDF a mano (sin costo, con el número del local) | Envío automático con la API oficial de WhatsApp de Meta (cobra por mensaje) |
| Estado desde la casa del cliente | El comprobante lleva el número y su código de barras; el QR de los PDF solo abre la orden dentro del ERP | **Etapa siguiente (opción B elegida)**: QR en el comprobante con un código aleatorio que abre una copia del PDF de ese equipo guardada en la nube (Cloudflare R2), disponible por años, sin cédula, IMEI completo, WhatsApp ni fotos internas |
| Bots no oficiales de WhatsApp | No se usan: WhatsApp suele bloquear esos números | — |
