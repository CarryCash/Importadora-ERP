import { PluginManifest } from '../plugin.contracts';
import { RIDE_PLUGIN_KEY } from '../ride/ride.manifest';

export const EMAIL_PLUGIN_KEY = 'sri-email';

export const EMAIL_PLUGIN_MANIFEST: PluginManifest = {
  key: EMAIL_PLUGIN_KEY,
  name: 'Plugin Email',
  version: '1.0.0',
  description:
    'Envía por correo SMTP el XML autorizado y el PDF generado por el Plugin RIDE al autorizarse un comprobante SRI, administrando cola de reintentos e historial.',
  category: 'integrations',
  icon: 'Plug',
  developer: 'Importadora ERP',
  erpCompatibility: '>=1.0.0 <2.0.0',
  capabilities: [
    'Envía XML autorizado + PDF oficial del RIDE por correo SMTP al autorizarse en el SRI',
    'Almacena credenciales SMTP cifradas (AES-256-GCM) por empresa',
    'Administra reintentos automáticos con espera progresiva ante fallos temporales',
    'Mantiene historial auditable por envío y permite reenvío manual',
  ],
  dependencies: [
    {
      pluginKey: RIDE_PLUGIN_KEY,
      minVersion: '1.0.0',
      optional: false,
    },
  ],
  requiredPermissions: [
    {
      permissionKey: 'sri.read',
      reason:
        'Consultar el XML autorizado, estado del comprobante y correo del cliente.',
    },
    {
      permissionKey: 'sri.manage',
      reason:
        'Enviar comprobantes electrónicos por correo y administrar reintentos.',
    },
  ],
  configSchema: [
    {
      key: 'smtp_host',
      label: 'Servidor SMTP (Host)',
      type: 'text',
      required: true,
      placeholder: 'smtp.gmail.com',
      description:
        'Ej. smtp.gmail.com, smtp.office365.com o servidor SMTP de tu dominio.',
    },
    {
      key: 'smtp_port',
      label: 'Puerto SMTP',
      type: 'number',
      required: true,
      defaultValue: 587,
      placeholder: '587',
    },
    {
      key: 'smtp_secure',
      label: 'Conexión SSL directa (puerto 465)',
      type: 'boolean',
      defaultValue: false,
      description:
        'Desactiva para STARTTLS (puerto 587) o activa para SSL directo (puerto 465).',
    },
    {
      key: 'smtp_user',
      label: 'Usuario SMTP',
      type: 'text',
      required: true,
      placeholder: 'facturacion@miempresa.com',
    },
    {
      key: 'smtp_password',
      label: 'Contraseña / Clave de aplicación SMTP',
      type: 'secret',
      required: true,
      placeholder: '••••••••••••',
      description:
        'Se almacena cifrada con AES-256-GCM y nunca vuelve en claro al navegador.',
    },
    {
      key: 'from_name',
      label: 'Nombre del remitente',
      type: 'text',
      required: false,
      placeholder: 'Importadora ERP · Facturación',
    },
    {
      key: 'from_email',
      label: 'Correo remitente (From)',
      type: 'text',
      required: true,
      placeholder: 'facturacion@miempresa.com',
    },
    {
      key: 'auto_send_on_auth',
      label: 'Enviar automáticamente al autorizarse un comprobante en el SRI',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'max_retries',
      label: 'Máximo de reintentos automáticos',
      type: 'number',
      required: true,
      defaultValue: 3,
    },
    {
      key: 'subject_template',
      label: 'Plantilla de asunto',
      type: 'text',
      defaultValue: '{tipo_doc} electrónica {numero} · {empresa}',
      description:
        'Variables: {empresa}, {tipo_doc}, {numero}, {cliente}, {total}, {clave_acceso}',
    },
    {
      key: 'body_template',
      label: 'Plantilla de mensaje',
      type: 'text',
      defaultValue:
        'Estimado/a {cliente}, adjuntamos su comprobante electrónico ({tipo_doc} N.º {numero}) emitido por {empresa} por un valor de {total}. Clave de acceso: {clave_acceso}.',
    },
  ],
  extensions: {
    routes: [
      {
        method: 'GET',
        path: '/api/ext/sri-email/deliveries',
        permission: 'sri.read',
      },
      {
        method: 'POST',
        path: '/api/ext/sri-email/documents/:id/send',
        permission: 'sri.manage',
      },
      {
        method: 'POST',
        path: '/api/ext/sri-email/deliveries/:id/retry',
        permission: 'sri.manage',
      },
      {
        method: 'POST',
        path: '/api/ext/sri-email/test',
        permission: 'sri.manage',
      },
    ],
    services: ['EmailPluginService'],
    scheduledTasks: [
      {
        key: 'sri-email-retry-queue',
        schedule: '*/5 * * * *',
        description:
          'Reintenta envíos pendientes de comprobantes XML/PDF que fallaron temporalmente.',
      },
    ],
    uiSlots: [
      {
        slot: 'sri.document.actions',
        label: 'Enviar XML + PDF',
        path: '/api/ext/sri-email/documents/:id/send',
        permission: 'sri.manage',
      },
    ],
  },
};
