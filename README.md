# Importadora ERP

Sistema de gestión empresarial en desarrollo para importadoras y distribuidoras, con enfoque inicial en las necesidades operativas de empresas en Ecuador.

El proyecto busca reunir en una sola plataforma la administración comercial, las compras, el inventario, las importaciones y las operaciones de bodega. Su objetivo es que cada operación conserve su historial y pueda relacionarse con los documentos y procesos que la originaron.

## Alcance del proyecto

La primera etapa del producto está enfocada en importadoras y distribuidoras. La visión es desarrollar un sistema modular que permita habilitar las funciones que cada empresa necesita y ampliar la plataforma progresivamente.

El alcance previsto incluye:

- Administración de empresas, sucursales, usuarios, roles y permisos.
- Gestión de clientes, proveedores y productos.
- Ventas, compras y seguimiento de pedidos.
- Control de inventario, bodegas, recepciones, transferencias y despachos.
- Registro y seguimiento de operaciones de importación y sus costos asociados.
- Punto de venta para operaciones presenciales.
- Finanzas operativas, con una evolución prevista hacia tesorería y conciliación.
- Contabilidad y gestión de personal como etapas futuras.
- Adaptación progresiva a procesos empresariales y requisitos aplicables en Ecuador.

El desarrollo se realiza por etapas. La visión completa del producto no significa que todos los módulos estén disponibles actualmente.

## Estado actual

El repositorio contiene el ERP (aplicación web), la aplicación de caja para Windows, una API y una base de datos PostgreSQL. Incluye módulos operativos relacionados con ventas, productos, compras, proveedores, inventario, bodegas, logística, importaciones, clientes, usuarios y reportes.

El punto de venta permite registrar ventas, aplicar descuentos, recibir pagos por distintos medios y calcular impuestos según la tarifa configurada para cada producto. Sus registros son internos: el POS aún no equivale a una solución de emisión y autorización de comprobantes electrónicos del SRI.

La contabilidad general, la conciliación bancaria completa, la nómina y las integraciones oficiales de comercio exterior forman parte de la visión del producto o requieren desarrollo y validación antes de considerarse disponibles para producción.

## Tecnologías

- ERP (aplicación web): Next.js
- Caja (punto de venta): aplicación de Windows con Electron
- API: NestJS
- Base de datos: PostgreSQL
- Administrador de base de datos: pgAdmin
- Gestión de dependencias: pnpm
- Entorno de ejecución: Docker Compose

## Cómo funciona

El sistema corre en una computadora de la oficina que hace de servidor. No usa la nube ni un dominio.

```
 PC de la oficina (servidor)                         PCs de caja
 ┌──────────────────────────────────┐                ┌────────────────────┐
 │ ERP  → http://localhost:3000     │                │ Caja (programa)    │
 │ API completo (solo esta PC) 3001 │◄── red local ──│  pantalla del POS  │
 │ Puerto de cajas (red local) 3002 │                └────────────────────┘
 │ Base de datos (solo esta PC)     │
 └──────────────────────────────────┘
```

- **El ERP se usa solo en la PC de la oficina**, en `http://localhost:3000`. Desde otras computadoras no se abre.
- **El punto de venta es un programa de Windows llamado «Caja»** que se instala en cada computadora de caja. No se usa desde el navegador.
- Las cajas se conectan al servidor por el **puerto 3002**. Ese puerto solo atiende lo que necesita la caja; cualquier otra petición se rechaza.
- La base de datos, pgAdmin y el API completo solo responden en la PC de la oficina.

## Requisitos

En la PC de la oficina:

- Windows 10 u 11
- Docker Desktop
- Git

(Node.js y pnpm solo hacen falta para desarrollar o generar el instalador de la Caja.)

En las PCs de caja: solo Windows 10 u 11. No se instala nada más que el programa «Caja».

## Instalación en un servidor de la nube (D92)

Para tener el ERP en un servidor de internet que **solo ve su red privada** (Tailscale, sin dominio),
con la base de datos cerrada, el servidor asegurado y una copia diaria cifrada fuera del servidor, siga la
guía **[deploy/nube/README.md](deploy/nube/README.md)**. Las cajas se conectan escribiendo la dirección de
cajas del servidor (por ejemplo `erp.tail1234.ts.net:8443`).

## Instalación en la PC de la oficina

Se hace una sola vez.

1. Elige la computadora que será el servidor, conectada por cable al router. Solo tiene que estar prendida mientras el negocio atiende.
2. En el router, reserva una IP fija para esa computadora (por ejemplo `192.168.1.10`).
3. Instala [Docker Desktop](https://www.docker.com/products/docker-desktop/) y [Git](https://git-scm.com/download/win). En Docker Desktop → Settings → General, activa **«Start Docker Desktop when you sign in»** para que el ERP arranque solo al prender la PC.
4. Descarga el proyecto:

   ```powershell
   git clone https://github.com/CarryCash/Importadora-ERP.git
   ```

5. Abre la carpeta y haz doble clic en **`Instalar-ERP.bat`**. El instalador:
   - Revisa que Docker esté funcionando.
   - Pregunta la carpeta para las copias de seguridad (por defecto `OneDrive\ERP-Copias`).
   - Crea el archivo `.env` con claves largas y al azar. No tienes que escribir ninguna clave.
   - Ofrece guardar una copia de las claves (`ERP-claves.env`) en la carpeta de copias, para poder restaurar en otra PC si esta se daña.
   - Abre el puerto de las cajas (3002) en el firewall; Windows pide permiso de administrador.
   - Construye e inicia el ERP (la primera vez tarda varios minutos), crea el acceso directo **ERP** en el escritorio y lo abre.
   - Muestra la dirección que hay que escribir en la app Caja.

   Puedes volver a ejecutarlo cuando quieras: si el `.env` ya existe, no lo cambia.

6. Como el sistema está recién instalado, en lugar del login aparece **«Crear el usuario administrador»**: escribe el nombre del negocio, tu nombre, el usuario y una contraseña de al menos 12 caracteres. Al guardar entras directo al ERP.

   Esta pantalla solo aparece mientras no exista ningún usuario y solo funciona desde la PC de la oficina.

7. Se abre el **recorrido del sistema**, que te lleva paso a paso: tipo de negocio, datos de la empresa, productos, inventario, cajeros, cajas, copias en la nube y SRI. Lo puedes volver a abrir desde tu menú de usuario → **Recorrido del sistema**.

### Copias de seguridad en la nube

En **Configuración → Copias y nube**:

- El ERP hace una copia completa de la información todos los días a la hora que elijas (si a esa hora la PC estaba apagada, la hace al volver a prenderla) y también con el botón **Hacer copia ahora**.
- Las copias se guardan en la carpeta elegida al instalar. Si está dentro de OneDrive, se suben solas a la nube. Con Google Drive: instala «Google Drive para escritorio» → Preferencias → Mi computadora → Agregar carpeta.
- Desde la misma pantalla se descarga o se **restaura** una copia. Antes de restaurar, el ERP guarda una copia del estado actual.
- Cada copia se **verifica** al crearla (huella SHA-256 y lectura completa) y cada 7 días el ERP **prueba restaurarla** en una base aparte que luego borra (también con el botón **Probar restauración**). Si una copia falla, está dañada, tiene más de 2 días o la prueba falla, aparece en las notificaciones del administrador.
- Las copias tienen todos los datos del negocio: no compartas esa carpeta.

**Si la PC se daña:** instala el ERP en otra PC con `Instalar-ERP.bat`, elige la misma carpeta de la nube (el instalador encuentra `ERP-claves.env` y ofrece usar esas claves), crea un administrador temporal y restaura la última copia desde **Copias y nube**.

### Servicio técnico (reparación de celulares)

Se enciende en **Configuración → Funciones** (o eligiendo el tipo de negocio «Celulares y servicio técnico») y aparece en el menú como **Servicio técnico**:

1. **Recibir equipo**: cliente con su WhatsApp, equipo e IMEI, revisión de cómo llega (a la vista o con una prueba), fotos, condiciones y aviso de privacidad. Sin firma: la orden lleva la constancia de quién recibió y cuándo, y un código QR para pegar en el equipo. Nunca se anota el PIN ni el patrón.
2. Al abrirlo, **Registrar hallazgo** con fotos (batería inflada, humedad…). Queda con fecha y hora y no se puede cambiar ni borrar; si algo quedó mal se agrega una corrección.
3. **Avisar al cliente**: se guarda el PDF exacto enviado, a qué número y quién avisó («Aviso registrado»), y aparte cuando el cliente confirma que lo recibió. Luego se registra su respuesta con el medio, el precio autorizado y la captura del chat.
4. **Entregar**: precio final y garantía (7 días por defecto, contados desde la entrega); el acta lleva quién retiró, quién entregó y la fecha de vencimiento.

En la **Caja** el equipo se cobra con la factura: la cajera agrega a la venta el repuesto o la revisión, pulsa **Servicio** (se llena solo con el cliente, el equipo y el trabajo) y al cobrar se imprimen la etiqueta para pegar en el equipo y el comprobante del cliente. En *Más → Servicio técnico* busca todos los equipos de un cliente, agrega el saldo a la venta y los entrega. El técnico completa la revisión en el ERP.

Las condiciones, los días de garantía, el aviso de privacidad y los trabajos rápidos de la Caja se cambian en **Servicio técnico → Condiciones y garantía**. Para buscar una orden se escanea su QR o se escribe el número, el WhatsApp o el IMEI.

Guía completa de la ventana: [docs/servicio-tecnico/README.md](docs/servicio-tecnico/README.md).

### Actualizar el ERP

Doble clic en **`Actualizar-ERP.bat`**: hace una copia de seguridad, descarga la última versión de GitHub y reinicia el ERP. Los datos no se tocan.

### Comandos útiles

```powershell
docker compose ps
```

```powershell
docker compose logs -f backend frontend
```

Para detener el ERP sin borrar los datos:

```powershell
docker compose down
```

Los datos de PostgreSQL se guardan en el volumen de Docker `importadora-db-data`. El comando `docker compose down -v` **borra ese volumen y todos los datos**. pgAdmin está en [http://localhost:5050](http://localhost:5050) (la contraseña está en `.env`).

## Instalación en cada PC de caja

1. Descarga el instalador **`Caja-Setup-x.y.z.exe`** desde la sección [Releases](https://github.com/CarryCash/Importadora-ERP/releases) del repositorio (o cópialo con una USB) y ábrelo.
   Windows puede mostrar «Windows protegió su PC» porque el instalador no tiene firma digital: elige **Más información → Ejecutar de todas formas**.
2. Abre **Caja** desde el acceso directo del escritorio.
3. La primera vez pide la dirección del servidor. Escribe la IP de la PC de la oficina (por ejemplo `192.168.1.10`), pulsa **Probar conexión** y luego **Guardar y abrir la caja**.
4. Ingresa con el usuario del cajero.

Atajos de la caja:

- **F11**: pantalla completa (se recuerda la próxima vez).
- **Ctrl+Shift+S**: cambiar la dirección del servidor.

Si la caja pierde la conexión con el servidor, puede seguir vendiendo en modo sin conexión (si la empresa lo permite en la configuración del POS). Las ventas se suben solas cuando vuelve la red.

### Generar el instalador de la caja

El instalador se genera en la PC de desarrollo y se vuelve a generar cuando cambia el punto de venta:

```powershell
cd pos-desktop
npm install
npm run dist
```

Queda en `pos-desktop\dist\Caja-Setup-<versión>.exe`. Antes de generar uno nuevo, sube la versión en `pos-desktop/package.json`. Al instalarlo encima del anterior se conserva la dirección del servidor.

La guía detallada está en `docs/pos/INSTALAR-CAJA.md`.

## Desarrollo local

1. Copia `.env.example` como `.env` y `backend/.env.example` como `backend/.env`.
2. Completa las variables de entorno con valores seguros. El secreto `JWT_SECRET` debe ser aleatorio y tener al menos 32 caracteres.
3. Instala las dependencias desde la raíz del proyecto:

   ```bash
   pnpm install
   ```

4. Inicia PostgreSQL:

   ```bash
   docker compose up -d db
   ```

5. Prepara la base de datos:

   ```bash
   pnpm init:db
   ```

6. Crea el primer usuario administrador: al abrir el ERP sin usuarios aparece la pantalla «Crear el usuario administrador». También se puede hacer por consola definiendo temporalmente las variables `BOOTSTRAP_ADMIN_*` en `backend/.env`:

   ```bash
   pnpm create:admin
   ```

   Después de crear el usuario, elimina esas variables del archivo.

7. Inicia la API y la aplicación web en terminales separadas:

   ```bash
   pnpm dev:backend
   ```

   ```bash
   pnpm dev:frontend
   ```

El ERP se ejecuta por defecto en el puerto 3000 y la API en el 3001, ambos solo para esta computadora. El puerto de cajas (3002) se abre junto con la API. El ERP utiliza `/api/*` para comunicarse con la API.

Para probar la caja en desarrollo, con la API corriendo:

```powershell
cd pos-desktop
npm install
npm run build:web
npm start
```

La pantalla de la caja está en `frontend/pos-app` y comparte componentes con el ERP.

Para compilar ambos proyectos:

```bash
pnpm build
```

## Punto de venta en Ecuador

El punto de venta permite registrar operaciones con consumidor final, aplicar descuentos, recibir pagos por distintos medios y calcular el impuesto según la tarifa configurada para cada producto.

La tarifa inicial está configurada en el proyecto y puede modificarse por producto mediante el endpoint `PATCH /api/products/:id/tax-rate`. Por ejemplo:

```json
{
  "iva_rate": 0
}
```

La tarifa aplicable depende del producto y de su tratamiento tributario. Antes de usar el sistema en operaciones reales, la configuración debe revisarse con el asesor correspondiente.

El registro de una venta y la asignación de un número interno no constituyen por sí solos un comprobante electrónico autorizado por el SRI. La emisión en producción requiere desarrollar y validar los procesos de comprobantes electrónicos que correspondan, incluida la firma y transmisión.

Si se utiliza una base de datos existente, aplica la migración del punto de venta:

```text
data/migrations/20261025_pos_ecuador.sql
```

## Desarrollo y contribuciones

El proyecto se encuentra en desarrollo. Las funciones y módulos pueden cambiar conforme avancen las etapas y se validen los procesos.

Antes de proponer o implementar cambios, revisa la documentación disponible en `docs/`, especialmente:

- `docs/ERP_Ecuador_especificacion_maestra.md`: visión funcional y alcance previsto.
- `docs/DEVELOPMENT_ROADMAP.md`: etapas de desarrollo y estado del trabajo.

Las contribuciones, sugerencias y reportes de problemas son bienvenidos. Para reportar un problema, incluye los pasos para reproducirlo y el resultado esperado.

## Aviso

Este proyecto es una herramienta de gestión en desarrollo. La presencia de una función o cálculo en la aplicación no constituye una certificación de cumplimiento tributario, contable, laboral o regulatorio. Las operaciones deben validarse de acuerdo con las reglas vigentes y con asesoría profesional cuando corresponda.
