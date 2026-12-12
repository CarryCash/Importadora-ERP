# Requisitos para vender este ERP como sistema de facturación en Ecuador

> **Documento de investigación (D76, diciembre 2026). No es asesoría legal ni tributaria.**
> Se armó con búsquedas web de fuentes secundarias (estudios jurídicos, medios y blogs de proveedores).
> No se descargó ni se leyó el texto oficial de las resoluciones. **Confirmar cada punto con un asesor
> tributario/legal y con el portal del SRI antes de vender.**

## 1. Registro de proveedores de sistemas de facturación (lo más importante)

**Resolución NAC-DGERCGC26-00000027** (SRI, firmada el 27-jul-2026, publicada en el Registro Oficial a fines de julio de 2026).

| Obligación | Qué significa para nosotros | Estado en el ERP |
|---|---|---|
| Inscribirse en el **Registro de Proveedores de Sistemas Informáticos y Servicios de Facturación Electrónica** | Aplica a quien es dueño de la licencia y del código de un sistema que se comercializa a terceros, y a quien almacena comprobantes de forma comercial. | **Pendiente (trámite del dueño del ERP).** Las fuentes dicen que el plazo para los proveedores existentes vencía alrededor del **4-nov-2026**: verificar si aún se puede registrar o si hay sanción por registro tardío. |
| Agregar al RUC un **establecimiento y la actividad económica** de la prestación | Códigos CIIU citados por las fuentes: **J62021002** (desarrollo de sistemas de facturación electrónica) y **J62021003** (comercialización de sistemas de terceros). En sociedades, la actividad debe ser coherente con el objeto social. | Pendiente (trámite). |
| Cada comprobante electrónico debe llevar el **RUC del proveedor del sistema** en *información adicional* | Plazo de adecuación citado: unos 60 días desde la publicación (fines de septiembre de 2026). | **Hecho (D76):** campo «RUC del proveedor del sistema» en SRI → Firma .p12 y ambiente. Se agrega como `<campoAdicional nombre="RUC Proveedor">` a todos los comprobantes. **El nombre exacto del campo no está confirmado en la ficha técnica oficial: verificarlo.** |
| El SRI publica el listado de proveedores registrados | Los clientes pueden verificar que el sistema está registrado. | Informativo. |

## 2. Normas de emisión de comprobantes

- **Resolución NAC-DGERCGC18-00000233** (y reformas): normas de emisión, entrega y transmisión de comprobantes de venta, retención y documentos complementarios; esquema **offline** (sin prevalidación).
- **Transmisión inmediata obligatoria desde enero de 2026** según las fuentes. El plazo tradicional de 72 horas cambió varias veces (en 2024 se amplió por los cortes de luz; una fuente cita hasta cuatro días hábiles).
  → En el ERP el plazo es **configurable** (SRI → Firma .p12 y ambiente, por defecto 72 h) y la pestaña **Contingencia** muestra lo que está por vencer. **Confirmar el plazo vigente y ajustarlo.**
- **Anulación de comprobantes:** las fuentes difieren (día 7 o día 10 del mes siguiente). El ERP anula el documento interno y avisa que hay que pedir la anulación en SRI en línea.
- **Retenciones:** se entregan dentro de los 5 días de recibida la factura (Reglamento a la LRTI). El ERP avisa si se emite fuera de ese plazo.
- **Consumidor final:** el límite lo configura el administrador (Cajas → Configuración).
- **Fichas técnicas y XSD oficiales:** las estructuras XML del ERP (factura 2.1.0, nota de crédito 1.1.0, nota de débito 1.0.0, liquidación 1.1.0, guía 1.1.0, retención 2.0.0) se armaron según la estructura conocida de las fichas técnicas, **sin validar contra los XSD oficiales**. Validarlas en el ambiente de pruebas del SRI antes de vender.

## 3. Protección de datos personales (LOPDP)

- **Ley Orgánica de Protección de Datos Personales** (R.O. 5.º Supl. 459, 26-may-2021) y su **Reglamento** (Decreto 904, R.O. 3.er Supl. 435, 13-nov-2023).
- Quien vende el ERP y además lo **aloja** (nube) es **encargado del tratamiento** de los datos de los clientes de cada empresa. Hace falta:
  - Contrato de encargo con cada empresa cliente (finalidad, medidas de seguridad, subencargados, devolución/borrado al terminar).
  - Medidas de seguridad (el ERP ya aísla datos por empresa, cifra el certificado .p12 y tiene bitácora de auditoría).
  - Si el proveedor no está domiciliado en Ecuador: representante en el país.
  - Evaluación de impacto si se tratan datos sensibles.
- Si el ERP se instala en el servidor del cliente (sin alojarlo), el proveedor no trata los datos, pero sí debe dar soporte con acceso controlado.
- Consultas: **Superintendencia de Protección de Datos Personales**.

## 4. Otros puntos a revisar con el asesor

- Contrato de licencia / términos de servicio y SLA (disponibilidad para cumplir la transmisión inmediata).
- Facturación del propio proveedor (IVA sobre la licencia o la suscripción).
- Conservación de comprobantes: el emisor debe guardar los XML autorizados el tiempo que exige la ley tributaria (el ERP los conserva en `sri_documents`).
- Firma electrónica: cada empresa usa **su propio** certificado .p12 de una entidad acreditada; el proveedor no debe firmar por el cliente.

## Fuentes consultadas (secundarias)

- Vistazo: [Proveedores de sistemas de facturación electrónica deberán registrarse ante el SRI](https://www.vistazo.com/negocios/economia/2026-07-30-proveedores-sistemas-facturacion-electronica-deberan-registrarse-sri-ecuador-NC11138036)
- Lexis: [SRI crea registro obligatorio de proveedores de facturación electrónica](https://www.lexis.com.ec/noticias/sri-crea-registro-obligatorio-de-proveedores-de-facturacion-electronica)
- NMS Law: [Registro obligatorio de proveedores (ago-2026)](https://nmslaw.com.ec/blog/2026/08/03/registro-obligatorio-proveedores-sistemas-facturacion-electronica-ecuador/)
- Primicias: [Plazo y catastro de proveedores](https://www.primicias.ec/economia/facturacion-electronica-sri-proveedores-plazo-catastro-listado-136322/)
- El Mercurio: [Registro en el RUC de la actividad](https://elmercurio.com.ec/nacional/2026/07/28/sri-registro-ruc-proveedores-facturacion-electronica-ecuador/)
- Moore Ecuador: [Conectados No. 168](https://ec.moore-global.com/wp-content/uploads/sites/12/2026/09/Conectados-Moore-No.-168-SRI-crea-el-Registro-de-Proveedores-de-Sistemas-Informaticos-y-Servicios-de-Facturacion-Electronica.pdf)
- TresCloud: [Inclusión del RUC del proveedor (Odoo)](https://www.trescloud.com/blog/nuestro-blog-1/resolucion-sri-nac-dgercgc26-00000027-inclusion-ruc-proveedor-del-sistema-de-facturacion-electronica-en-odoo-197)
- Azur: [RUC del proveedor en el XML 2026](https://azur.com.ec/blog/ruc-del-proveedor-de-facturacion-electronica-en-tus-comprobantes-nueva-obligacion-2026)
- Siigo: [Transmisión inmediata de comprobantes](https://www.siigo.com/ec/blog/obligaciones-fiscales/transmision-inmediata-comprobantes-electronicos/)
- El Comercio: [Emisión inmediata desde enero de 2026](https://www.elcomercio.com/actualidad/negocios/sri-exigira-emision-inmediata-facturas-electronicas-enero-2026/)
- Primicias: [Ampliación del plazo por cortes de luz](https://www.primicias.ec/economia/sri-plazo-facturas-electronicas-cortes-luz-82955)
- NMS Law: [Reforma por emergencia eléctrica (nov-2024)](https://nmslaw.com.ec/blog/2024/11/04/sri-reforma-normas-comprobantes-emergencia-electrica-ecuador/)
- gob.ec: [Ley Orgánica de Protección de Datos Personales](https://www.gob.ec/regulaciones/ley-organica-proteccion-datos-personales-0)
- EY Ecuador: [Reglamento de la LOPDP](https://www.ey.com/content/dam/ey-unified-site/ey-com/es-ec/technical/tax/documents/ey-legal-alert-nov1-reglamento-lopdp.pdf)
