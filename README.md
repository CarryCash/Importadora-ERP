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

El repositorio contiene una aplicación web, una API y una base de datos PostgreSQL. Incluye módulos operativos relacionados con ventas, productos, compras, proveedores, inventario, bodegas, logística, importaciones, clientes, usuarios y reportes.

El punto de venta permite registrar ventas, aplicar descuentos, recibir pagos por distintos medios y calcular impuestos según la tarifa configurada para cada producto. Sus registros son internos: el POS aún no equivale a una solución de emisión y autorización de comprobantes electrónicos del SRI.

La contabilidad general, la conciliación bancaria completa, la nómina y las integraciones oficiales de comercio exterior forman parte de la visión del producto o requieren desarrollo y validación antes de considerarse disponibles para producción.

## Tecnologías

- Aplicación web: Next.js
- API: NestJS
- Base de datos: PostgreSQL
- Administrador de base de datos: pgAdmin
- Gestión de dependencias: pnpm
- Entorno de ejecución: Docker Compose

## Requisitos

Para ejecutar el proyecto localmente se requiere:

- Git
- Node.js
- pnpm
- Docker Desktop

## Inicio rápido con Docker

1. Clona el repositorio y abre una terminal en su carpeta raíz.
2. Inicia Docker Desktop y espera a que el motor esté disponible.
3. Copia el archivo `.env.example` como `.env`.
4. Completa las variables de entorno. Usa contraseñas seguras y define un `JWT_SECRET` aleatorio de al menos 32 caracteres.
5. Construye e inicia los servicios:

   ```bash
   docker compose up -d --build
   ```

6. Revisa que los servicios estén activos:

   ```bash
   docker compose ps
   ```

7. Abre la aplicación web en [http://localhost:3000](http://localhost:3000).

La primera ejecución prepara la base de datos y los servicios de la aplicación. pgAdmin está disponible en [http://localhost:5050](http://localhost:5050), y la API utiliza por defecto el puerto 3001.

Para revisar los registros de la API y la aplicación web:

```bash
docker compose logs -f backend frontend
```

Para detener los servicios sin borrar los datos:

```bash
docker compose down
```

Los datos de PostgreSQL se conservan en el volumen `importadora-db-data`. El comando `docker compose down -v` elimina el volumen y los datos guardados en él.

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

La aplicación web se ejecuta por defecto en el puerto 3000 y la API en el 3001. La aplicación web utiliza `/api/*` para comunicarse con la API.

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
```
