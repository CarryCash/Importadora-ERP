import { PluginManifest } from '../plugin.contracts';

export const RIDE_PLUGIN_KEY = 'ride-pdf';

export const RIDE_PLUGIN_MANIFEST: PluginManifest = {
  key: RIDE_PLUGIN_KEY,
  name: 'Plugin RIDE',
  version: '1.0.0',
  description:
    'Construye y almacena el PDF oficial del RIDE (Factura 01 y Nota de Crédito 04) usando los datos autorizados por el SRI, con código de barras de clave de acceso y diseño configurable.',
  category: 'tax',
  icon: 'FileText',
  developer: 'Importadora ERP',
  erpCompatibility: '>=1.0.0 <2.0.0',
  capabilities: [
    'Construye PDF oficial RIDE (Factura 01 y Nota de Crédito 04) desde comprobantes del SRI',
    'Almacena los PDFs generados en base de datos con huella SHA-256 para descarga y envío',
    'Genera código de barras Code128 de la clave de acceso de 49 dígitos',
    'Personaliza plantilla visual, color corporativo, logotipo y columnas con vista previa',
  ],
  dependencies: [],
  requiredPermissions: [
    {
      permissionKey: 'sri.read',
      reason:
        'Leer los datos tributarios autorizados, ítems y formas de pago de los comprobantes SRI.',
    },
    {
      permissionKey: 'sri.manage',
      reason:
        'Generar y almacenar los archivos PDF RIDE en la base de datos de la empresa.',
    },
  ],
  configSchema: [
    {
      key: 'preset',
      label: 'Estilo de plantilla RIDE',
      type: 'select',
      required: true,
      defaultValue: 'classic_sri',
      options: [
        { value: 'classic_sri', label: 'Clásica SRI (dos columnas estándar)' },
        {
          value: 'modern_brand',
          label: 'Moderna corporativa (encabezado en color)',
        },
        { value: 'compact', label: 'Compacta' },
      ],
    },
    {
      key: 'accent_color',
      label: 'Color corporativo (hex)',
      type: 'text',
      required: false,
      defaultValue: '#17365D',
      placeholder: '#17365D',
      description: 'Color utilizado en encabezados y recuadros del PDF RIDE.',
    },
    {
      key: 'include_company_logo',
      label: 'Incluir logotipo de la empresa',
      type: 'boolean',
      defaultValue: true,
      description:
        'Usa automáticamente el logotipo configurado en Configuración → Apariencia.',
    },
    {
      key: 'show_branch_address',
      label: 'Mostrar dirección de sucursal / establecimiento',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'show_discount_column',
      label: 'Mostrar columna de descuento en ítems',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'show_tax_breakdown',
      label: 'Mostrar desglose de bases imponibles (IVA 15% / 0%)',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'auto_generate_on_auth',
      label:
        'Construir y almacenar PDF automáticamente al autorizarse en el SRI',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'footer_note',
      label: 'Mensaje o nota legal al pie del PDF',
      type: 'text',
      defaultValue:
        'Gracias por su preferencia. Comprobante electrónico emitido conforme al SRI Ecuador.',
      placeholder: 'Condiciones de garantía, devolución o mensaje al cliente',
    },
  ],
  extensions: {
    routes: [
      {
        method: 'GET',
        path: '/api/ext/ride-pdf/documents/:id/pdf',
        permission: 'sri.read',
      },
      {
        method: 'POST',
        path: '/api/ext/ride-pdf/documents/:id/generate',
        permission: 'sri.manage',
      },
      {
        method: 'POST',
        path: '/api/ext/ride-pdf/preview',
        permission: 'sri.read',
      },
    ],
    services: ['RidePluginService'],
    scheduledTasks: [],
    uiSlots: [
      {
        slot: 'sri.document.actions',
        label: 'PDF RIDE oficial',
        path: '/api/ext/ride-pdf/documents/:id/pdf',
        permission: 'sri.read',
      },
    ],
  },
};
