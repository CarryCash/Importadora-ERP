import * as crypto from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import {
  ERP_CORE_VERSION,
  PluginCategory,
  PluginConfigField,
  PluginDependency,
  PluginExtensionPoints,
  PluginManifest,
} from './plugin.contracts';
import { isValidSemver, satisfiesSemverRange } from './semver.util';

export type ScanStatus = 'accepted' | 'rejected' | 'quarantined';
export type ScanCheckStatus = 'passed' | 'warning' | 'failed';
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface ScanCheckStep {
  step: string;
  label: string;
  status: ScanCheckStatus;
  detail: string;
}

export interface ScanFinding {
  code: string;
  severity: FindingSeverity;
  category:
    | 'malware_risk'
    | 'binary_blocked'
    | 'manifest_error'
    | 'compatibility'
    | 'permission_policy';
  message: string;
}

export interface PluginPackageScanResult {
  status: ScanStatus;
  summary: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  pluginKey: string | null;
  pluginName: string | null;
  pluginVersion: string | null;
  checks: ScanCheckStep[];
  findings: ScanFinding[];
  manifest: PluginManifest | null;
}

const MAX_PACKAGE_BYTES = 512 * 1024; // 512 KB para manifiestos declarativos
const KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_CATEGORIES: PluginCategory[] = [
  'sales',
  'inventory',
  'finance',
  'tax',
  'logistics',
  'integrations',
  'productivity',
  'other',
];
const ALLOWED_CONFIG_TYPES = new Set([
  'text',
  'number',
  'boolean',
  'select',
  'secret',
]);
const FORBIDDEN_EXTENSIONS =
  /\.(exe|dll|bat|cmd|ps1|vbs|vbe|js|mjs|cjs|sh|msi|scr|jar|com|pif|zip|rar|7z|tar|gz)$/i;
const PROTECTED_ADMIN_PERMISSIONS = new Set([
  'plugins.manage',
  'settings.manage',
  'users.manage',
]);

const THREAT_PATTERNS: Array<{
  code: string;
  regex: RegExp;
  message: string;
  severity: FindingSeverity;
}> = [
  {
    code: 'THREAT_SCRIPT_TAG',
    regex: /<\s*script\b|javascript\s*:|on(?:error|load|click|mouseover)\s*=/i,
    message:
      'Se detectaron etiquetas o manejadores de scripts embebidos (posible XSS/inyección).',
    severity: 'critical',
  },
  {
    code: 'THREAT_CODE_EXEC',
    regex:
      /\b(?:eval|Function)\s*\(|require\s*\(\s*['"`](?:child_process|fs|net|http|https|vm|os)['"`]\s*\)/i,
    message:
      'Se detectaron primitivas de ejecución dinámica de código o acceso al sistema operativo.',
    severity: 'critical',
  },
  {
    code: 'THREAT_SHELL_SPAWN',
    regex:
      /\b(?:execSync|execFile|spawnSync|spawn)\s*\(|\bprocess\.(?:env|exit|kill)\b/i,
    message:
      'Se detectaron invocaciones a procesos de sistema o lectura de variables de entorno del servidor.',
    severity: 'critical',
  },
  {
    code: 'THREAT_DESTRUCTIVE_SQL',
    regex:
      /\b(?:DROP\s+TABLE|TRUNCATE\s+TABLE|ALTER\s+TABLE\s+users|DELETE\s+FROM\s+users)\b/i,
    message:
      'Se detectaron sentencias SQL destructivas contra tablas críticas del ERP.',
    severity: 'critical',
  },
  {
    code: 'THREAT_CORE_ROUTE_OVERRIDE',
    regex:
      /\/api\/(?:auth|users|accounting|sri|pos|sales|inventory|finance|company)\b/i,
    message:
      'El paquete intenta declarar o interceptar rutas reservadas del núcleo del ERP.',
    severity: 'high',
  },
];

@Injectable()
export class PluginSecurityScannerService {
  constructor(private readonly db: DatabaseService) {}

  async scanPackage(input: {
    fileName?: unknown;
    contentBase64?: unknown;
    contentText?: unknown;
  }): Promise<PluginPackageScanResult> {
    const rawName =
      typeof input.fileName === 'string' && input.fileName.trim()
        ? input.fileName.trim()
        : 'plugin-manifest.json';
    const fileName = rawName.slice(0, 200);

    let buffer: Buffer;
    if (typeof input.contentBase64 === 'string' && input.contentBase64.trim()) {
      const clean = input.contentBase64
        .replace(/^data:[^;]+;base64,/, '')
        .trim();
      buffer = Buffer.from(clean, 'base64');
    } else if (typeof input.contentText === 'string') {
      buffer = Buffer.from(input.contentText, 'utf8');
    } else {
      throw new BadRequestException(
        'Adjunta un archivo de manifiesto (.json) o pega su contenido.',
      );
    }

    if (buffer.length === 0) {
      throw new BadRequestException('El paquete del plugin está vacío.');
    }
    if (buffer.length > MAX_PACKAGE_BYTES) {
      throw new BadRequestException(
        `El paquete excede el límite permitido (${MAX_PACKAGE_BYTES / 1024} KB).`,
      );
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const checks: ScanCheckStep[] = [];
    const findings: ScanFinding[] = [];

    // 1. Verificación de tipo de paquete y detección de binarios/ejecutables
    const isBinaryExecutable =
      this.hasExecutableSignature(buffer) || buffer.includes(0);
    const hasBlockedExt = FORBIDDEN_EXTENSIONS.test(fileName);
    if (isBinaryExecutable || hasBlockedExt) {
      findings.push({
        code: 'BINARY_OR_EXECUTABLE_BLOCKED',
        severity: 'critical',
        category: 'binary_blocked',
        message: isBinaryExecutable
          ? 'El archivo contiene firma binaria o ejecutable no permitida (posible binario malicioso).'
          : `La extensión de "${fileName}" está bloqueada por seguridad. Solo se aceptan manifiestos .json.`,
      });
      checks.push({
        step: 'integrity',
        label: 'Integridad y formato del paquete',
        status: 'failed',
        detail: `Bloqueado por formato inseguro (SHA-256: ${sha256.slice(0, 12)}…).`,
      });
    } else {
      checks.push({
        step: 'integrity',
        label: 'Integridad y formato del paquete',
        status: 'passed',
        detail: `${buffer.length} bytes · SHA-256 ${sha256.slice(0, 16)}…`,
      });
    }

    const text = buffer.toString('utf8');

    // 2. Escaneo estático de amenazas / código malicioso
    const threatHits = THREAT_PATTERNS.filter((p) => p.regex.test(text));
    if (threatHits.length > 0) {
      for (const hit of threatHits) {
        findings.push({
          code: hit.code,
          severity: hit.severity,
          category: 'malware_risk',
          message: hit.message,
        });
      }
      checks.push({
        step: 'security_scan',
        label: 'Análisis de seguridad y amenazas',
        status: 'failed',
        detail: `${threatHits.length} patrón(es) de riesgo detectado(s).`,
      });
    } else {
      checks.push({
        step: 'security_scan',
        label: 'Análisis de seguridad y amenazas',
        status: 'passed',
        detail:
          'Sin scripts embebidos, primitivas de ejecución ni rutas reservadas.',
      });
    }

    // 3. Validación de manifiesto y compatibilidad
    let rawJson: Record<string, unknown> | null = null;
    if (!isBinaryExecutable) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          rawJson = parsed as Record<string, unknown>;
        } else {
          findings.push({
            code: 'MANIFEST_NOT_OBJECT',
            severity: 'medium',
            category: 'manifest_error',
            message: 'El manifiesto JSON debe ser un objeto con sus metadatos.',
          });
        }
      } catch {
        findings.push({
          code: 'INVALID_JSON',
          severity: 'medium',
          category: 'manifest_error',
          message: 'El archivo no tiene una sintaxis JSON válida.',
        });
      }
    }

    const manifest = rawJson
      ? this.validateManifestObject(rawJson, findings)
      : null;
    const manifestHasErrors = findings.some(
      (f) => f.category === 'manifest_error' || f.category === 'compatibility',
    );
    checks.push({
      step: 'manifest_compat',
      label: 'Manifiesto y compatibilidad ERP',
      status: manifestHasErrors || !manifest ? 'failed' : 'passed',
      detail:
        manifest && !manifestHasErrors
          ? `${manifest.key}@${manifest.version} compatible con ERP ${ERP_CORE_VERSION}`
          : 'Errores de estructura, versión semántica o compatibilidad.',
    });

    // 4. Auditoría de permisos y aislamiento de extensiones
    if (manifest) {
      await this.auditPermissionsAndExtensions(manifest, findings);
    }
    const policyErrors = findings.some(
      (f) => f.category === 'permission_policy',
    );
    checks.push({
      step: 'permissions_scope',
      label: 'Permisos y puntos de integración',
      status: !manifest ? 'warning' : policyErrors ? 'failed' : 'passed',
      detail: !manifest
        ? 'No evaluado por errores previos en el manifiesto.'
        : policyErrors
          ? 'Permisos inválidos o rutas fuera del espacio aislado /api/ext/.'
          : `${manifest.requiredPermissions.length} permiso(s) verificado(s) contra el catálogo del ERP.`,
    });

    const hasThreat = findings.some(
      (f) =>
        f.category === 'malware_risk' ||
        f.category === 'binary_blocked' ||
        f.severity === 'critical',
    );
    const status: ScanStatus = hasThreat
      ? 'quarantined'
      : findings.length > 0 || !manifest
        ? 'rejected'
        : 'accepted';

    const summary =
      status === 'accepted'
        ? `Verificación aprobada. El plugin "${manifest!.name}" quedó listo para instalarse desde el catálogo.`
        : status === 'quarantined'
          ? 'Paquete bloqueado en cuarentena por riesgos de seguridad o patrones potencialmente maliciosos.'
          : 'Paquete rechazado por errores de validación, permisos o incompatibilidad con el ERP.';

    return {
      status,
      summary,
      fileName,
      fileSize: buffer.length,
      sha256,
      pluginKey:
        manifest?.key ??
        (typeof rawJson?.key === 'string' ? rawJson.key.slice(0, 80) : null),
      pluginName:
        manifest?.name ??
        (typeof rawJson?.name === 'string' ? rawJson.name.slice(0, 120) : null),
      pluginVersion:
        manifest?.version ??
        (typeof rawJson?.version === 'string'
          ? rawJson.version.slice(0, 40)
          : null),
      checks,
      findings,
      manifest: status === 'accepted' ? manifest : null,
    };
  }

  private hasExecutableSignature(buf: Buffer): boolean {
    if (buf.length < 2) return false;
    // MZ (Windows PE .exe/.dll)
    if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
    // ELF (Linux binary)
    if (
      buf.length >= 4 &&
      buf[0] === 0x7f &&
      buf[1] === 0x45 &&
      buf[2] === 0x4c &&
      buf[3] === 0x46
    )
      return true;
    // ZIP/JAR/APK PK header
    if (
      buf.length >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      buf[2] === 0x03 &&
      buf[3] === 0x04
    )
      return true;
    return false;
  }

  private validateManifestObject(
    raw: Record<string, unknown>,
    findings: ScanFinding[],
  ): PluginManifest | null {
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const version = typeof raw.version === 'string' ? raw.version.trim() : '';
    const description =
      typeof raw.description === 'string' ? raw.description.trim() : '';
    const developer =
      typeof raw.developer === 'string' ? raw.developer.trim() : '';
    const category =
      typeof raw.category === 'string'
        ? (raw.category.trim() as PluginCategory)
        : 'other';
    const icon =
      typeof raw.icon === 'string' && raw.icon.trim()
        ? raw.icon.trim().slice(0, 60)
        : 'Puzzle';
    const erpCompatibility =
      typeof raw.erpCompatibility === 'string' && raw.erpCompatibility.trim()
        ? raw.erpCompatibility.trim()
        : '>=1.0.0 <2.0.0';

    if (!KEY_RE.test(key)) {
      findings.push({
        code: 'INVALID_PLUGIN_KEY',
        severity: 'medium',
        category: 'manifest_error',
        message:
          'El campo "key" es obligatorio y debe usar formato kebab-case (ej. mi-plugin-erp).',
      });
    }
    if (!name || !developer) {
      findings.push({
        code: 'MISSING_IDENTITY',
        severity: 'medium',
        category: 'manifest_error',
        message: 'Los campos "name" y "developer" son obligatorios.',
      });
    }
    if (!isValidSemver(version)) {
      findings.push({
        code: 'INVALID_SEMVER',
        severity: 'medium',
        category: 'manifest_error',
        message: 'La versión debe cumplir formato SemVer (ej. 1.0.0).',
      });
    }
    if (!ALLOWED_CATEGORIES.includes(category)) {
      findings.push({
        code: 'INVALID_CATEGORY',
        severity: 'low',
        category: 'manifest_error',
        message: `Categoría "${category}" no reconocida. Usa: ${ALLOWED_CATEGORIES.join(', ')}.`,
      });
    }
    if (!satisfiesSemverRange(ERP_CORE_VERSION, erpCompatibility)) {
      findings.push({
        code: 'ERP_INCOMPATIBLE',
        severity: 'high',
        category: 'compatibility',
        message: `El rango erpCompatibility ("${erpCompatibility}") no es compatible con el ERP actual (${ERP_CORE_VERSION}).`,
      });
    }

    const requiredPermissions = Array.isArray(raw.requiredPermissions)
      ? raw.requiredPermissions
          .filter((p): p is Record<string, unknown> =>
            Boolean(p && typeof p === 'object'),
          )
          .map((p) => ({
            permissionKey:
              typeof p.permissionKey === 'string' ? p.permissionKey.trim() : '',
            reason:
              typeof p.reason === 'string' ? p.reason.trim().slice(0, 240) : '',
          }))
          .filter((p) => Boolean(p.permissionKey))
      : [];

    const dependencies: PluginDependency[] = Array.isArray(raw.dependencies)
      ? raw.dependencies
          .filter((d): d is Record<string, unknown> =>
            Boolean(d && typeof d === 'object'),
          )
          .map((d) => ({
            pluginKey:
              typeof d.pluginKey === 'string' ? d.pluginKey.trim() : '',
            minVersion:
              typeof d.minVersion === 'string'
                ? d.minVersion.trim()
                : undefined,
            optional: Boolean(d.optional),
          }))
          .filter((d) => Boolean(d.pluginKey))
      : [];

    const configSchema: PluginConfigField[] = Array.isArray(raw.configSchema)
      ? raw.configSchema
          .filter((f): f is Record<string, unknown> =>
            Boolean(f && typeof f === 'object'),
          )
          .map((f) => {
            const type = typeof f.type === 'string' ? f.type.trim() : 'text';
            if (!ALLOWED_CONFIG_TYPES.has(type)) {
              findings.push({
                code: 'INVALID_CONFIG_FIELD_TYPE',
                severity: 'medium',
                category: 'manifest_error',
                message: `Tipo de campo de configuración no permitido: "${type}".`,
              });
            }
            return {
              key: typeof f.key === 'string' ? f.key.trim() : '',
              label: typeof f.label === 'string' ? f.label.trim() : '',
              type: (ALLOWED_CONFIG_TYPES.has(type)
                ? type
                : 'text') as PluginConfigField['type'],
              required: Boolean(f.required),
              placeholder:
                typeof f.placeholder === 'string' ? f.placeholder : undefined,
              description:
                typeof f.description === 'string' ? f.description : undefined,
              defaultValue:
                typeof f.defaultValue === 'string' ||
                typeof f.defaultValue === 'number' ||
                typeof f.defaultValue === 'boolean'
                  ? f.defaultValue
                  : undefined,
              options: Array.isArray(f.options)
                ? (f.options as Array<{ value: string; label: string }>)
                : undefined,
            };
          })
          .filter((f) => Boolean(f.key && f.label))
      : [];

    const rawExt = (
      raw.extensions && typeof raw.extensions === 'object' ? raw.extensions : {}
    ) as Record<string, unknown>;
    const extensions: PluginExtensionPoints = {
      routes: Array.isArray(rawExt.routes)
        ? (rawExt.routes as PluginExtensionPoints['routes'])
        : [],
      services: Array.isArray(rawExt.services)
        ? (rawExt.services as string[])
        : [],
      scheduledTasks: Array.isArray(rawExt.scheduledTasks)
        ? (rawExt.scheduledTasks as PluginExtensionPoints['scheduledTasks'])
        : [],
      uiSlots: Array.isArray(rawExt.uiSlots)
        ? (rawExt.uiSlots as PluginExtensionPoints['uiSlots'])
        : [],
    };

    const capabilities = Array.isArray(raw.capabilities)
      ? raw.capabilities
          .filter(
            (c): c is string => typeof c === 'string' && Boolean(c.trim()),
          )
          .slice(0, 20)
      : [];

    if (!key || !name || !developer || !version) return null;

    return {
      key,
      name: name.slice(0, 120),
      version,
      description: description.slice(0, 1000),
      category: ALLOWED_CATEGORIES.includes(category) ? category : 'other',
      icon,
      developer: developer.slice(0, 120),
      erpCompatibility,
      capabilities,
      dependencies,
      requiredPermissions,
      configSchema,
      extensions,
    };
  }

  private async auditPermissionsAndExtensions(
    manifest: PluginManifest,
    findings: ScanFinding[],
  ) {
    const requestedKeys = manifest.requiredPermissions.map(
      (p) => p.permissionKey,
    );
    if (requestedKeys.length > 0) {
      for (const perm of requestedKeys) {
        if (PROTECTED_ADMIN_PERMISSIONS.has(perm)) {
          findings.push({
            code: 'PRIVILEGE_ESCALATION_BLOCKED',
            severity: 'critical',
            category: 'permission_policy',
            message: `Un plugin no puede solicitar el permiso administrativo restringido "${perm}".`,
          });
        }
      }

      const catalogRes = await this.db.query(
        `SELECT permission_key FROM permission_catalog WHERE permission_key = ANY($1::text[])`,
        [requestedKeys],
      );
      const existing = new Set(
        (catalogRes.rows as Array<{ permission_key: string }>).map(
          (r) => r.permission_key,
        ),
      );
      for (const perm of requestedKeys) {
        if (!existing.has(perm)) {
          findings.push({
            code: 'UNKNOWN_PERMISSION',
            severity: 'high',
            category: 'permission_policy',
            message: `El permiso solicitado "${perm}" no existe en el catálogo oficial del ERP.`,
          });
        }
      }
    }

    const declaredSet = new Set(requestedKeys);
    const expectedPrefix = `/api/ext/${manifest.key}/`;
    for (const route of manifest.extensions.routes ?? []) {
      if (!String(route.path ?? '').startsWith(expectedPrefix)) {
        findings.push({
          code: 'ISOLATED_ROUTE_PREFIX_REQUIRED',
          severity: 'high',
          category: 'permission_policy',
          message: `La ruta "${route.path}" debe estar aislada bajo el prefijo "${expectedPrefix}".`,
        });
      }
      if (!route.permission || !declaredSet.has(route.permission)) {
        findings.push({
          code: 'UNDECLARED_ROUTE_PERMISSION',
          severity: 'high',
          category: 'permission_policy',
          message: `La ruta "${route.path}" referencia un permiso no declarado (${route.permission}).`,
        });
      }
    }

    for (const slot of manifest.extensions.uiSlots ?? []) {
      if (slot.permission && !declaredSet.has(slot.permission)) {
        findings.push({
          code: 'UNDECLARED_SLOT_PERMISSION',
          severity: 'high',
          category: 'permission_policy',
          message: `El slot UI "${slot.slot}" referencia un permiso no declarado (${slot.permission}).`,
        });
      }
    }
  }
}
