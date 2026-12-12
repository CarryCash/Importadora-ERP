# Agente local del POS (D62)

Programa pequeño que corre en la PC de cada caja. Hace lo que el navegador no puede hacer solo:

- **Imprimir el ticket directo en la ticketera** (ESC/POS), sin el cuadro de impresión de Windows, con tildes y eñe, corte de papel y código de barras.
- **Abrir el cajón de dinero** (pulso por el conector RJ11 de la ticketera).
- **Leer la balanza** por puerto serie.

Si el agente no está instalado o está apagado, el POS sigue funcionando: imprime por el navegador como antes y el cajón se abre con la llave.

## 1. Instalación (una vez por caja)

### Opción A · Instalador asistido en Windows (recomendado)

1. Copia esta carpeta `agent` a la PC de la caja (por ejemplo en `C:\pos-agent`). Asegúrate de tener **Node.js 18 o superior** instalado (https://nodejs.org, versión LTS).
2. En el ERP: **Cajas → Dispositivos → Nuevo agente**, elige la caja y copia el **código de vinculación** (vale 15 minutos y sirve una sola vez).
3. Haz doble clic en **`Instalar-Agente-POS.bat`** (ejecuta `instalar-windows.ps1` con un asistente gráfico nativo de Windows).
4. Ingresa la URL del servidor y el código de vinculación cuando el asistente lo solicite para vincular y dejar operativo el agente.

### Opción B · Instalación manual por PowerShell

1. Instala **Node.js 18 o superior** (https://nodejs.org, versión LTS).
2. Copia esta carpeta `agent` a la PC de la caja, por ejemplo en `C:\pos-agent`.
3. En el ERP: **Cajas → Dispositivos → Nuevo agente**, elige la caja y copia el **código de vinculación** (vale 15 minutos y sirve una sola vez).
4. En la PC de la caja, abre PowerShell en la carpeta del agente y ejecuta:

```powershell
node pos-agent.js vincular --servidor https://erp.miempresa.com --codigo ABCDE23456
```

5. Arráncalo: `node pos-agent.js`. Debe decir «escuchando en http://127.0.0.1:17800».
6. Prueba la ticketera: `node pos-agent.js probar` (imprime una página con tildes, eñe y código de barras).

La vinculación se guarda en `%USERPROFILE%\.pos-agent.json` (contiene la clave de la caja: no la compartas). Para cambiar de caja o si se perdió, en el ERP usa **Nuevo código** y vuelve a vincular.

### Arrancar solo al encender la PC

Programador de tareas de Windows → **Crear tarea básica** → «Al iniciar sesión» → Iniciar un programa:

- Programa: `C:\Program Files\nodejs\node.exe`
- Argumentos: `C:\pos-agent\pos-agent.js`
- Iniciar en: `C:\pos-agent`

En propiedades marca «Ejecutar tanto si el usuario inició sesión como si no» solo si la ticketera es de red; para impresoras compartidas de Windows conviene dejarlo con el usuario de la caja.

## 2. Configuración (desde el ERP, no aquí)

Todo se configura en **Cajas → Dispositivos** y el agente lo recibe en su aviso de cada minuto:

| Ticketera | Qué poner | Notas |
|---|---|---|
| **De red** (Ethernet/Wi-Fi) | IP y puerto (normalmente 9100) | La más confiable. Dale IP fija en el router. |
| **USB instalada en Windows** | Ruta compartida `\\NOMBREPC\Ticketera` | Comparte la impresora en Windows con el driver «Generic / Text Only» o el del fabricante en modo RAW. |
| **Puerto** | `COM3`, `LPT1` o `/dev/usb/lp0` (Linux) | Para ticketeras serie o paralelo antiguas, o USB en Linux. |
| **Navegador** | — | Sin agente: imprime con el cuadro de Windows. El cajón no se puede abrir así. |

- **Ancho del papel** (58 u 80 mm) y **copias** salen de la configuración de la caja en el ERP.
- **Cajón**: se conecta con cable RJ11 a la ticketera. Pin 2 (lo normal) o pin 5 (algunos cajones dobles). Si no abre, prueba con el otro pin.
- **Abrir al cobrar en efectivo**: si está activado, el cajón se abre solo al cobrar con efectivo. Cada apertura manual pide un motivo y queda registrada (Cajas → Dispositivos → Aperturas del cajón).

### Balanza

1. En la carpeta del agente ejecuta una vez: `npm install serialport`.
2. En el ERP activa la balanza, pon el puerto (`COM4`), la velocidad (9600 es lo más común), el pedido que espera la balanza (ninguno si manda el peso continuo; `W`, `P` o `ENQ` según el manual) y la unidad.
3. En el POS, el botón **Pesar** aparece en los productos que se venden con decimales (kilos, libras).

### Datáfono (D67)

En **Cajas → Dispositivos → Configurar** se agregan los datáfonos de la caja (Datafast, Medianet o el simulador): puerto o IP, MID y TID. El cajero cobra y el cliente pasa la tarjeta; el agente cobra **el monto que le da el servidor** (no el navegador) y devuelve la respuesta firmada. Si la red se corta a mitad del cobro, la respuesta queda en `~/.pos-agent-card.json` y se reenvía sola.

- **Simulador** (solo pruebas): según los centavos del monto, .51 rechaza, .52 cancela, .53 sin conexión, .54 pierde la respuesta (prueba «Consultar de nuevo»), .55 espera la tarjeta 60 s (prueba «Cancelar») y .56 pide firma; lo demás aprueba.
- **Datafast y Medianet**: responden «no integrado» hasta que se programe su protocolo con la documentación del adquirente (`docs/pos/datafono-integrado.md` §8). Nunca aprueban nada simulado.

## 3. Seguridad

- El agente solo escucha en `127.0.0.1` (no se puede usar desde otra PC).
- Solo acepta pedidos desde las direcciones del ERP y con un **pase firmado** por el servidor para esa caja (vence en 12 horas; el POS lo renueva solo).
- El servidor guarda la clave de la caja cifrada. Al **Desvincular** en el ERP, el agente deja de ser aceptado al instante.

## 4. Problemas comunes

| Síntoma | Qué revisar |
|---|---|
| El POS dice «Agente apagado» | ¿Está corriendo `node pos-agent.js`? ¿El puerto en el ERP coincide (17800)? |
| «Pase no válido o vencido» | Recarga el POS (F5). Si sigue, vuelve a vincular con un código nuevo. |
| «La impresora no responde» | Haz ping a la IP de la ticketera; revisa que el puerto sea 9100. |
| Salen símbolos raros en vez de tildes | La ticketera no tiene la página de códigos PC858; prueba con el driver del fabricante o avísanos el modelo. |
| El cajón no abre | Cambia el pin (2 ↔ 5); revisa que el cable RJ11 vaya a la ticketera y no al teléfono. |
| La balanza no responde | Revisa puerto COM en el Administrador de dispositivos, la velocidad y el tipo de pedido. |
| Chrome bloquea la conexión al agente | Usa Chrome/Edge actualizado; el agente ya responde el permiso de «red privada». |

## 5. Matriz de dispositivos

Estado honesto de lo probado. «Simulado» = probado con una impresora falsa que recibe los bytes; **no** con el equipo físico.

| Dispositivo / modo | Estado |
|---|---|
| ESC/POS por red (puerto 9100) | Simulado: bytes, tildes/eñe (PC858), cajón y corte verificados con pruebas automáticas |
| Impresora compartida de Windows (RAW) | Sin probar en equipo físico |
| Puerto COM / LPT / `/dev/usb/lp0` | Sin probar en equipo físico |
| Epson TM-T20 / TM-T88 | Sin probar (compatibles ESC/POS, deberían funcionar) |
| Xprinter / 3nStar / Bixolon genéricas 58/80 mm | Sin probar |
| Cajón por RJ11 (pin 2 / pin 5) | Comando verificado; sin probar con cajón físico |
| Balanza serie (tramas «ST,GS,+1.234kg», «  1.234 kg», gramos, libras) | Interpretación de tramas probada; sin probar con balanza física |
| Lector de código de barras USB | No necesita agente (funciona como teclado) |

Cuando se pruebe un modelo, anótalo aquí con fecha y resultado.

## 6. Pruebas

```powershell
npm test
```
