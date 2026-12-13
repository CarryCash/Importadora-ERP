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

- Git
- Node.js
- pnpm
- Docker Desktop

En las PCs de caja: solo Windows 10 u 11. No se instala nada más que el programa «Caja».

## Instalación en la PC de la oficina

Se hace una sola vez.

1. Elige una computadora que pueda quedar prendida, conectada por cable al router. En Windows, desactiva la suspensión.
2. En el router, reserva una IP fija para esa computadora (por ejemplo `192.168.1.10`). Para saber su IP actual usa `ipconfig` y mira «Dirección IPv4».
3. Instala Docker Desktop y actívalo para que arranque con Windows.
4. Clona el repositorio y abre una terminal en su carpeta raíz.
5. Copia el archivo `.env.example` como `.env` y completa las variables. Usa contraseñas largas y define `JWT_SECRET` y `SRI_CERT_SECRET` con al menos 32 caracteres aleatorios.
6. Construye e inicia los servicios:

   ```bash
   docker compose up -d --build
   ```

7. Revisa que los servicios estén activos:

   ```bash
   docker compose ps
   ```

8. **Firewall:** para que las cajas lleguen al servidor hay que abrir el puerto 3002 una vez en la PC de la oficina (PowerShell como administrador):

   ```powershell
   New-NetFirewallRule -DisplayName "ERP - cajas (3002)" -Direction Inbound -Protocol TCP -LocalPort 3002 -Profile Private -Action Allow
   ```

   La regla solo se aplica a redes privadas. Si Windows marcó tu red como «pública», cámbiala a «privada» en Configuración → Red e Internet.

9. Abre el ERP en [http://localhost:3000](http://localhost:3000).
10. En el ERP, entra a **Cajas y turnos**, crea una caja por cada computadora y asigna los cajeros en **Equipo**.

La primera ejecución prepara la base de datos. pgAdmin está disponible en [http://localhost:5050](http://localhost:5050).

Para revisar los registros de la API y del ERP:

```bash
docker compose logs -f backend frontend
```

Para detener los servicios sin borrar los datos:

```bash
docker compose down
```

Los datos de PostgreSQL se conservan en el volumen `importadora-db-data`. El comando `docker compose down -v` elimina el volumen y los datos guardados en él.

## Instalación en cada PC de caja

1. Copia el instalador `Caja-Setup-1.0.0.exe` a la computadora (USB o carpeta compartida) y ábrelo.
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

6. Crea el primer usuario administrador. Define temporalmente las variables `BOOTSTRAP_ADMIN_*` en `backend/.env` y ejecuta:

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
