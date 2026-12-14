# ERP en la nube, en red privada — guía paso a paso (D92)

El ERP pasa de la computadora de la oficina a un servidor alquilado en internet, pero el servidor
**no se ve desde internet**: solo lo alcanzan las computadoras de su **red privada** (Tailscale):
la oficina, las cajas y, si quiere, su celular o la computadora de su casa. **No hace falta dominio.**
Mientras no termine esta guía, la oficina sigue funcionando como hoy.

## Cómo queda

```
Computadoras de su red privada (oficina, cajas, celular)
        │  túnel cifrado de Tailscale (nadie más entra)
        ▼
Servidor en la nube (cerrado a internet)
   ├── https://erp.<su-red>.ts.net        → ERP (navegador)
   ├── https://erp.<su-red>.ts.net:8443   → entrada de cajas (solo rutas del punto de venta)
   └── base de datos (red interna, sin internet, sin puertos)
```

| Protección | Cómo |
|---|---|
| Quién llega al servidor | Solo equipos de su red privada. Desde internet no responde nada (firewall cerrado) |
| Datos en el camino | Túnel cifrado de Tailscale (WireGuard) y además HTTPS. Tailscale conecta los equipos pero **no puede leer** lo que pasa por el túnel |
| Base de datos | Red interna de Docker sin salida a internet; sin puertos; sin pgAdmin |
| Servidor | Solo entra con llave SSH y por la red privada (sin contraseñas ni root); actualizaciones de seguridad automáticas |
| Cuentas del ERP | Límite de intentos por equipo y verificación en dos pasos (paso 9) |
| Copias | El ERP hace su copia diaria en el servidor; además una copia **cifrada** sale cada día a otra nube (paso 8) |
| Claves | Se crean al azar en el servidor y nunca se muestran; el archivo `.env` no se sube a GitHub |

**Si se cae el internet del local:** la Caja sigue vendiendo y envía las ventas cuando vuelve.
El ERP (compras, inventario, servicio técnico) necesita internet en ese momento.

## Qué necesita (lo crea usted)

1. **Cuenta de Tailscale** (gratis para uso personal: hasta 3 usuarios y 100 equipos) en tailscale.com.
   Active la verificación en dos pasos de esa cuenta (o entre con una cuenta de Google/Microsoft que la tenga).
2. **Servidor (VPS)** con **Ubuntu 24.04**, 2 GB de RAM como mínimo (4 GB recomendado), 40 GB de disco.
   Proveedores conocidos: Hetzner, DigitalOcean, Vultr, Contabo (≈ $6–15 al mes). Al crearlo, elija
   **«SSH key»** (llave SSH), no contraseña. Active la verificación en dos pasos en la cuenta del proveedor.
3. **Cloudflare R2** (gratis hasta 10 GB) para las copias cifradas — opcional, pero recomendado.

> **Datos personales (LOPDP).** El servidor guarda datos de clientes. Anote el proveedor y el país del
> servidor y póngalos en el aviso de privacidad (ERP → Servicio técnico → Condiciones y garantía →
> Aviso de privacidad). Si el servidor está fuera de Ecuador, es una transferencia internacional de datos:
> conviene confirmarlo con su abogado o contador.

### Antes de empezar, en su computadora

1. **Llave SSH** (una sola vez), en PowerShell:

   ```powershell
   ssh-keygen -t ed25519 -C "erp"
   ```

   Acepte la ruta propuesta y ponga una frase. Al crear el servidor pegue el contenido de
   `C:\Users\<usted>\.ssh\id_ed25519.pub` (la parte **pública**). La otra nunca se comparte.
2. **Tailscale**: instálelo desde tailscale.com/download e ingrese con su cuenta.
3. En la consola de Tailscale (login.tailscale.com) → **DNS**: active **MagicDNS** y **HTTPS Certificates**.

## Pasos

### 1. Entrar al servidor recién creado

```powershell
ssh root@IP-DEL-SERVIDOR
```

(Es la única vez que se entra por la IP pública: al final del paso 2 queda cerrada.)

### 2. Preparar, asegurar y cerrar el servidor

```bash
git clone https://github.com/CarryCash/Importadora-ERP.git /srv/erp/app
bash /srv/erp/app/deploy/nube/preparar-servidor.sh
```

Durante el script aparece un enlace de Tailscale: ábralo e ingrese con su cuenta para unir el servidor
a su red privada (queda con el nombre `erp`). Al final el script muestra las dos direcciones
(ERP y cajas) y el servidor deja de verse desde internet.

En otra ventana, **antes de cerrar esta**, pruebe entrar por la red privada:

```powershell
ssh erp@erp
```

Después, en la consola de Tailscale → **Machines** → `erp` → **Disable key expiry**, para que el
servidor no salga de la red privada a los 180 días.

> Si alguna vez no puede entrar por SSH, use la **consola web** del proveedor del servidor.

Ya dentro como `erp`:

```bash
sudo chown -R erp:erp /srv/erp/app
```

### 3. Traer las claves de la oficina

Las claves `JWT_SECRET` y `SRI_CERT_SECRET` del servidor deben ser **las mismas de la oficina**: con
ellas están cifradas la firma electrónica del SRI, los códigos de verificación en dos pasos y las cajas
vinculadas. En la computadora de la oficina (PowerShell, en la carpeta del ERP):

```powershell
scp .env erp@erp:/home/erp/env-oficina
```

### 4. Crear la configuración del servidor

```bash
cd /srv/erp/app/deploy/nube
bash crear-config.sh --oficina /home/erp/env-oficina
shred -u /home/erp/env-oficina
```

Guarde una copia de `deploy/nube/.env` en su gestor de contraseñas (sin él no se recupera la firma del SRI).

### 5. Encender el ERP

```bash
docker compose --env-file .env up -d --build
```

La primera vez tarda (compila el ERP). Después, desde una computadora de su red privada, abra la
dirección del ERP que mostró el paso 2 (`https://erp.<su-red>.ts.net`): debe salir el candado.

### 6. Pasar los datos de la oficina

En la oficina, en el ERP: **Configuración → Copias y nube → Hacer copia ahora**. Esa copia (`erp-….dump`)
queda en la carpeta de copias. Súbala y cárguela:

```powershell
scp "RUTA\erp-AAAAMMDD-HHMMSS-manual.dump" erp@erp:/home/erp/
```

```bash
cd /srv/erp/app/deploy/nube
bash restaurar-copia.sh /home/erp/erp-AAAAMMDD-HHMMSS-manual.dump
```

Fotos de productos (si las hay): en la oficina, en la carpeta del ERP

```powershell
docker compose cp backend:/app/backend/uploads .\uploads
scp -r .\uploads erp@erp:/home/erp/
```

y en el servidor:

```bash
docker compose --env-file .env cp /home/erp/uploads/. backend:/app/backend/uploads/
```

Desde ese momento **deje de usar el ERP de la oficina** (lo que se registre ahí ya no pasa a la nube).

### 7. Cambiar las cajas

En cada computadora de caja:

1. Instale **Tailscale** e ingrese con la misma cuenta (queda en su red privada).
2. Instale **Caja 1.3.0** o superior.
3. En la Caja: **Ctrl+Shift+S**, escriba la dirección de cajas que mostró el paso 2
   (`erp.<su-red>.ts.net:8443`) → *Probar conexión* → *Guardar*. Se conecta por HTTPS y revisa el certificado.

Si se cae el internet, la caja sigue vendiendo y envía las ventas al volver.

### 8. Copia cifrada fuera del servidor (recomendado)

1. En Cloudflare → R2: cree el bucket `erp-copias` y un token de API con permiso de lectura y escritura
   solo en ese bucket.
2. En el servidor:

   ```bash
   sudo rclone config --config /root/.config/rclone/rclone.conf
   ```

   Nuevo remoto `r2`, tipo *Amazon S3 compatible* → proveedor *Cloudflare*, con el token y el endpoint
   que muestra Cloudflare.
3. Frase de cifrado (guárdela también en su gestor de contraseñas; sin ella las copias no se pueden abrir):

   ```bash
   openssl rand -base64 32 | sudo tee /etc/erp/frase-copias >/dev/null && sudo chmod 600 /etc/erp/frase-copias
   sudo cat /etc/erp/frase-copias   # cópiela a su gestor de contraseñas y limpie la pantalla
   printf 'DESTINO=r2:erp-copias\nDIAS_EN_LA_NUBE=90\n' | sudo tee /etc/erp/copia-afuera.conf
   sudo chmod 600 /etc/erp/copia-afuera.conf
   sudo bash /srv/erp/app/deploy/nube/copia-afuera.sh      # primera copia, para probar
   ```

4. Cada día a las 3:30 (después de la copia del ERP):

   ```bash
   echo '30 3 * * * root bash /srv/erp/app/deploy/nube/copia-afuera.sh' | sudo tee /etc/cron.d/erp-copia-afuera
   ```

Para abrir una copia cifrada: `gpg -d erp-….dump.gpg > erp-….dump` (pide la frase).

### 9. Verificación en dos pasos

Cada usuario entra a **Mi perfil → Autenticación multifactor**, escanea el código con Google
Authenticator (u otra app) y confirma. Cuando todos la tengan, el administrador la exige en
**Usuarios y permisos → Accesos y auditoría → Políticas → Exigir MFA**.

## Quién entra a la red privada

En la consola de Tailscale → **Machines** se ven todos los equipos de la red. Si una computadora se
pierde o un empleado se va, quítela de ahí: deja de llegar al servidor en el acto. No comparta su
cuenta de Tailscale; para otra persona use **Invite users** (máximo 3 usuarios en el plan gratuito).

## Actualizar el ERP

```bash
cd /srv/erp/app && git pull && cd deploy/nube && docker compose --env-file .env up -d --build
```

Las migraciones de la base se aplican solas al iniciar. Antes de actualizar, haga una copia desde
*Configuración → Copias y nube*.

## Si algo sale mal

- **Ver qué pasa:** `docker compose --env-file .env ps` y `docker compose --env-file .env logs --tail 100 backend`.
- **Volver a una copia:** `bash restaurar-copia.sh /srv/erp/copias/erp-….dump` (guarda antes lo que había).
- **No abre la dirección del ERP:** revise que la computadora tenga Tailscale conectado y que
  `sudo tailscale serve status` muestre los puertos 443 y 8443.
