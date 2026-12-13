# Aplicación «Caja» (D84)

El punto de venta ya no se abre en el navegador: es un programa de Windows («Caja») que se instala en
cada computadora de caja. El ERP se usa solo en la computadora de la oficina (el servidor).

```
 PC de la oficina (servidor)                         PCs de caja
 ┌──────────────────────────────────┐                ┌────────────────────┐
 │ ERP  → http://localhost:3000     │                │ Caja.exe           │
 │ API completo (solo esta PC) 3001 │◄── red local ──│  (pantalla del POS)│
 │ Puerto de cajas (red local) 3002 │                └────────────────────┘
 │ Base de datos (solo esta PC)     │
 └──────────────────────────────────┘
```

- **Puerto 3002 (cajas):** solo atiende lo que usa la caja (`/api/pos/…`, ingreso del cajero, formas de pago,
  fotos de productos y consulta de RUC). Cualquier otra ruta responde 403.
- **Puerto 3001 (API completo) y 3000 (ERP):** solo responden a la propia computadora de la oficina.

## 1. Computadora de la oficina (una sola vez)

1. Reserva una IP fija para esta PC en el router (por ejemplo `192.168.1.10`).
2. Deja el ERP corriendo como siempre (Docker: `docker compose up -d`).
3. Permite el puerto de cajas en el firewall de Windows, solo para la red privada (PowerShell como administrador):

   ```powershell
   New-NetFirewallRule -DisplayName "ERP - cajas (3002)" -Direction Inbound -Protocol TCP -LocalPort 3002 -Profile Private -Action Allow
   ```

4. Averigua la IP de esta PC con `ipconfig` («Dirección IPv4»).
5. En el ERP: **Cajas y turnos** → crea una caja por cada computadora y asigna los cajeros en **Equipo**.

## 2. Cada computadora de caja

1. Copia `Caja-Setup-1.0.0.exe` (USB o carpeta compartida) y ábrelo. Windows puede mostrar
   «Windows protegió su PC» porque el instalador no tiene firma digital: **Más información → Ejecutar de todas formas**.
2. Abre **Caja** desde el escritorio. La primera vez pide la dirección del servidor: escribe la IP de la
   oficina (por ejemplo `192.168.1.10`), pulsa **Probar conexión** y luego **Guardar y abrir la caja**.
3. Ingresa con el usuario del cajero.

Atajos: **F11** pantalla completa (se recuerda) · **Ctrl+Shift+S** cambiar la dirección del servidor.

Si la caja pierde la conexión, sigue funcionando el modo sin conexión (si la empresa lo permite) y las
ventas se suben solas cuando vuelve la red.

## 3. Generar el instalador (cuando cambie el POS)

En la computadora de desarrollo:

```powershell
cd pos-desktop
npm install
npm run dist
```

El instalador queda en `pos-desktop\dist\Caja-Setup-<versión>.exe`. Sube la versión en `pos-desktop/package.json`
antes de generar uno nuevo; al instalarlo encima se conserva la dirección del servidor.
