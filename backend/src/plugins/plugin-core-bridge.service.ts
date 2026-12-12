import * as crypto from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import {
  ErpCoreBridge,
  PluginConfigField,
  PluginManifest,
} from './plugin.contracts';

const ENCRYPTED_PREFIX = 'enc:v1:';

interface ConfigRow {
  config: Record<string, unknown> | null;
}

interface ActivePluginRow {
  status: string;
  granted_permissions: string[] | null;
  config: Record<string, unknown> | null;
}

@Injectable()
export class PluginCoreBridgeService {
  constructor(private readonly db: DatabaseService) {}

  private secretKey(): Buffer {
    const seed =
      process.env.PLUGIN_SECRET ||
      process.env.JWT_SECRET ||
      'importadora-erp-plugin-secret';
    return crypto.createHash('sha256').update(`erp-plugins:${seed}`).digest();
  }

  encryptSecret(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.secretKey(), iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${ENCRYPTED_PREFIX}${Buffer.concat([iv, tag, enc]).toString('base64')}`;
  }

  decryptSecret(value: unknown): string | null {
    if (typeof value !== 'string' || !value.startsWith(ENCRYPTED_PREFIX)) {
      return null;
    }
    const raw = Buffer.from(value.slice(ENCRYPTED_PREFIX.length), 'base64');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.secretKey(),
      iv,
    );
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      'utf8',
    );
  }

  maskConfigForClient(
    config: Record<string, unknown> | null | undefined,
    schema: PluginConfigField[] = [],
  ): Record<string, unknown> {
    const src = config && typeof config === 'object' ? config : {};
    const out: Record<string, unknown> = {};
    const secretKeys = new Set(
      schema.filter((f) => f.type === 'secret').map((f) => f.key),
    );
    for (const [k, v] of Object.entries(src)) {
      out[k] = secretKeys.has(k) ? (v ? '••••••••' : '') : v;
    }
    return out;
  }

  /**
   * Construye un puente aislado al ERP Core para el plugin indicado.
   * Impide el acceso a permisos no declarados o no aprobados al momento de instalar.
   */
  createBridge(params: {
    companyId: string;
    actorId: string;
    pluginKey: string;
    declaredPermissions: string[];
    grantedPermissions: string[];
    schema?: PluginConfigField[];
  }): ErpCoreBridge {
    const declaredSet = new Set(params.declaredPermissions);
    const grantedSet = new Set(
      params.grantedPermissions.filter((p) => declaredSet.has(p)),
    );

    const hasPermission = (permission: string) =>
      declaredSet.has(permission) && grantedSet.has(permission);

    const assertPermission = (permission: string) => {
      if (!hasPermission(permission)) {
        throw new ForbiddenException(
          `El plugin "${params.pluginKey}" no tiene autorización para acceder al permiso "${permission}".`,
        );
      }
    };

    return {
      coreVersion: process.env.ERP_CORE_VERSION || '1.0.0',
      companyId: params.companyId,
      actorId: params.actorId,
      pluginKey: params.pluginKey,
      grantedPermissions: Array.from(grantedSet),
      hasPermission,
      assertPermission,
      getConfig: async () => {
        const res = await this.db.query(
          `SELECT config FROM company_plugins WHERE company_id = $1 AND plugin_key = $2 AND status = 'active'`,
          [params.companyId, params.pluginKey],
        );
        const firstRow = res.rows[0] as ConfigRow | undefined;
        const row: Record<string, unknown> = firstRow?.config ?? {};
        const out: Record<string, unknown> = { ...row };
        for (const field of params.schema ?? []) {
          if (field.type === 'secret' && typeof out[field.key] === 'string') {
            out[field.key] =
              this.decryptSecret(out[field.key]) ?? out[field.key];
          }
        }
        return out;
      },
      logEvent: async (
        action: string,
        details: Record<string, unknown> = {},
      ) => {
        await this.db.query(
          `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes)
           VALUES ($1, $2, $3, 'erp.plugin', $4, 200, $5::jsonb)`,
          [
            params.companyId,
            params.actorId,
            `plugin.${action}`.slice(0, 60),
            params.pluginKey,
            JSON.stringify(details),
          ],
        );
      },
    };
  }

  private decryptConfig(
    rawConfig: Record<string, unknown> | null,
    schema: PluginConfigField[] = [],
  ): Record<string, unknown> {
    const out: Record<string, unknown> = { ...(rawConfig ?? {}) };
    for (const field of schema) {
      if (field.type === 'secret' && typeof out[field.key] === 'string') {
        out[field.key] = this.decryptSecret(out[field.key]) ?? out[field.key];
      }
    }
    return out;
  }

  async tryOpenActiveBridge(
    companyId: string,
    actorId: string,
    manifest: PluginManifest,
  ): Promise<{
    bridge: ErpCoreBridge;
    config: Record<string, unknown>;
  } | null> {
    const res = await this.db.query(
      `SELECT status, granted_permissions, config
       FROM company_plugins
       WHERE company_id = $1 AND plugin_key = $2`,
      [companyId, manifest.key],
    );
    const row = res.rows[0] as ActivePluginRow | undefined;
    if (!row || row.status !== 'active') return null;

    const bridge = this.createBridge({
      companyId,
      actorId,
      pluginKey: manifest.key,
      declaredPermissions: (manifest.requiredPermissions ?? []).map(
        (p) => p.permissionKey,
      ),
      grantedPermissions: row.granted_permissions ?? [],
      schema: manifest.configSchema ?? [],
    });
    const config = this.decryptConfig(row.config, manifest.configSchema ?? []);
    return { bridge, config };
  }

  async openActiveBridge(
    companyId: string,
    actorId: string,
    manifest: PluginManifest,
    requiredPermission?: string,
  ): Promise<{ bridge: ErpCoreBridge; config: Record<string, unknown> }> {
    const active = await this.tryOpenActiveBridge(companyId, actorId, manifest);
    if (!active) {
      throw new ConflictException(
        `El plugin "${manifest.name}" debe estar instalado y activo en Configuración → Plugins para realizar esta acción.`,
      );
    }
    if (requiredPermission) {
      active.bridge.assertPermission(requiredPermission);
    }
    return active;
  }
}
