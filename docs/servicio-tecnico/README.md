# Servicio técnico — README

> Guía de la ventana **Servicio técnico** del ERP (decisión D87 en `docs/DECISIONS.md`). Versión 1.0 · 2026-12-13.
> Pensada para un local que vende y repara celulares: deja **pruebas con fecha y hora** de cómo llegó cada
> equipo y de lo que se encontró al abrirlo, para poder defenderse cuando un cliente reclama
> («hice display y ahora falla otra cosa»).

---

## 1. Para qué sirve

| Problema del local | Cómo lo resuelve la ventana |
|---|---|
| El cliente dice que el equipo «llegó bien» | Revisión al recibir, fotos y firma del cliente en la orden |
| Al abrir aparece batería inflada o humedad en el pin | Hallazgo con fotos y hora, que **no se puede modificar ni borrar** |
| No hay constancia de que se avisó al cliente | Botón de WhatsApp que deja registrado cuándo y quién avisó |
| El cliente aprobó por chat y luego lo niega | Se registra su respuesta con fecha y hora |
| Reclamos de garantía | Acta de entrega con los días de garantía y hasta qué fecha cubre |
| Buscar rápido un equipo | Código QR en la orden y en la etiqueta del equipo |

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

## 4. Recibir equipo

Formulario en 5 partes. Al guardar se crea la orden con número `OS-000001`, `OS-000002`, etc.

1. **Cliente**
   - Buscar por WhatsApp, nombre o cédula. Encuentra al cliente aunque el número se haya guardado con 0, +593 o espacios.
   - Si no existe: **«No está registrado: registrarlo»** → nombre, WhatsApp y cédula o RUC (opcional).
   - Casilla para dejar constancia de que se informó al cliente el uso de sus datos (protección de datos).
   - Se puede usar otro WhatsApp solo para esa orden.
2. **Equipo y falla** — tipo (celular, tablet, laptop, reloj u otro), marca, modelo, IMEI o serie (`*#06#`), color, accesorios que deja y la falla con las palabras del cliente.
3. **Revisión al recibir** — 13 puntos, cada uno *Bien*, *Con falla* o *No se pudo revisar*:

   | | | |
   |---|---|---|
   | Enciende | Pantalla | Táctil |
   | Vidrio sin roturas | Carcasa y tapa | Sin señales de humedad |
   | Carga (pin) | Batería sin hinchazón | Cámaras |
   | Micrófono y parlantes | Botones | Señal, WiFi y Bluetooth |
   | Huella o reconocimiento facial | | |

   - Botón **«No enciende»**: marca todo como *No se pudo revisar*.
   - **Observaciones** (rayones, golpes, tornillos faltantes, si ya fue abierto).
   - **Fotos al recibir**: con la cámara de la PC o eligiendo archivos. Se reducen solas a unos 300 KB.
4. **Valores y técnico** — precio estimado, anticipo, días de garantía y técnico asignado.
5. **Condiciones y firma** — se muestran las condiciones vigentes y el cliente firma en pantalla (mouse, lápiz o dedo) o en la hoja impresa.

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
| Entrega | Gris | Entrega o devolución |

- **Registrar hallazgo:** título (con sugerencias), detalle y fotos. Por defecto **detiene la reparación** hasta que el cliente apruebe.
- **Registrar trabajo realizado:** por ejemplo «Cambio de pantalla y batería».
- **Agregar fotos** a cualquier registro (máximo 12 por registro). Clic en una foto para ampliarla.
- **Avisar al cliente por WhatsApp** (en cada hallazgo):
  1. Descarga el **informe técnico en PDF**.
  2. Abre el chat del cliente con el mensaje ya escrito.
  3. Se arrastra el PDF al chat y se envía.
  4. Al confirmar **«Sí, se envió»** queda registrado: *Avisado el 13/12/2026 16:27 por …*

### Historial

Registro automático de todo lo que pasó: creación, fotos, hallazgos, avisos, aprobación, cambios de estado y de datos.

### Columna derecha

- **Siguiente paso** — botones según el estado:
  - Registrar respuesta del cliente (aprobó / no aprobó, cómo respondió y nuevo precio).
  - Pasar a diagnóstico / a reparación / marcar listo para retirar (al marcar listo ofrece avisar por WhatsApp).
  - Entregar equipo reparado · Devolver sin reparar · Anular orden (pide el motivo).
- **Documentos** — imprimir o descargar en PDF la orden de recepción, el informe técnico y el acta de entrega; abrir el chat de WhatsApp.
- **Datos de la orden** — cliente, WhatsApp, equipo, IMEI, accesorios, técnico, precios, garantía, firma, respuesta del cliente y entrega. **Editar** permite cambiar WhatsApp, técnico, precio estimado, anticipo y garantía mientras la orden esté abierta.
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

Todos llevan el nombre y RUC del local (y el logo si está configurado) y un **código QR** con el número de orden.

| Documento | Contenido |
|---|---|
| **Orden de recepción** | Cliente y equipo, falla, revisión con colores, fotos de ingreso, precio, anticipo, garantía, condiciones numeradas y firma del cliente |
| **Informe técnico** | Hallazgos y trabajos con fecha, hora, técnico, fotos y cuándo se avisó; respuesta del cliente; nota de que los registros no se pueden modificar |
| **Acta de entrega y garantía** | Trabajo realizado, hallazgos informados, fecha de entrega, quién retira, precio final, anticipo, saldo, garantía con fecha de vencimiento y sus condiciones; firmas |

---

## 8. Condiciones y garantía

Se editan en **Servicio técnico → Condiciones y garantía**:

- **Condiciones que firma el cliente** (una por línea). Por defecto incluyen: daños ocultos al abrir el equipo, fallas posteriores por humedad o golpes, la información del equipo y el plazo de 90 días para retirar.
- **Días de garantía por defecto** (0 a 365; por defecto 30).
- **Qué cubre la garantía** (por defecto: solo la pieza cambiada y el trabajo; no cubre golpes, humedad, pantallas rotas ni equipos abiertos por otros).

Cada orden guarda las condiciones vigentes **el día en que se recibió**; cambiarlas después no altera órdenes anteriores.

---

## 9. Pruebas que no se pueden alterar

- **Hallazgos, fotos e historial** no se pueden modificar ni borrar. Lo impide la propia base de datos, no solo la pantalla.
- La única excepción es marcar una vez que se avisó al cliente.
- Las **órdenes no se borran**: se anulan con motivo.
- Cada foto guarda su huella (SHA-256) para demostrar que no se cambió.

---

## 10. Dónde se guardan los datos

- Todo, incluidas las fotos, se guarda **dentro de la base de datos** del ERP.
- Por eso la **copia diaria** de *Configuración → Copias y nube* (OneDrive o Google Drive) incluye las fotos.
- Las fotos se reducen en el navegador (máximo 1600 px, JPG) para que las copias no crezcan demasiado.

---

## 11. Lo que no hace (todavía)

| Tema | Hoy | Más adelante |
|---|---|---|
| Cobros | El anticipo y el saldo se cobran en la **Caja** como una venta; la orden solo los anota | — |
| WhatsApp | Se abre el chat y se adjunta el PDF a mano (sin costo, con el número del local) | Envío automático con la API oficial de WhatsApp de Meta (cobra por mensaje) |
| Estado desde la casa del cliente | El QR solo se usa dentro del local | Página pública con el estado cuando el ERP esté en la nube |
| Bots no oficiales de WhatsApp | No se usan: WhatsApp suele bloquear esos números | — |
