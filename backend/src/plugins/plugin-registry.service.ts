import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PluginManifest, PluginExtensionPoints } from './plugin.contracts';
import { isValidSemver } from './semver.util';

const KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

@Injectable()
export class PluginRegistryService implements OnModuleInit {
  private readonly logger = new Logger(PluginRegistryService.name);
  private readonly manifests = new Map<string, PluginManifest>();

  constructor(private readonly db: DatabaseService) {}

  async onModuleInit() {
    // Sincroniza únicamente manifiestos reales registrados; por defecto inicia vacío.
    if (this.manifests.size > 0) {
      await this.syncCatalogToDatabase();
    }
  }

  /**
   * Valida y registra un manifiesto en el registro central.
   * Impide registrar rutas o slots UI que usen permisos no declarados por el plugin.
   */
  register(manifest: PluginManifest): void {
    this.validateManifest(manifest);
    if (this.manifests.has(manifest.key)) {
      throw new Error(`El plugin "${manifest.key}" ya está registrado.`);
    }
    this.manifests.set(manifest.key, manifest);
    this.logger.log(
      `Manifiesto registrado en núcleo de plugins: ${manifest.key}@${manifest.version}`,
    );
  }

  validateManifest(manifest: PluginManifest): void {
    if (!KEY_RE.test(manifest.key)) {
      throw new BadRequestException(
        `Identificador de plugin inválido: "${manifest.key}". Usa formato kebab-case.`,
      );
    }
    if (!manifest.name?.trim() || !manifest.developer?.trim()) {
      throw new BadRequestException(
        `El manifiesto de "${manifest.key}" debe incluir nombre y desarrollador.`,
      );
    }
    if (!isValidSemver(manifest.version)) {
      throw new BadRequestException(
        `La versión "${manifest.version}" de "${manifest.key}" no cumple SemVer (x.y.z).`,
      );
    }

    const declaredPermissions = new Set(
      manifest.requiredPermissions.map((p) => p.permissionKey),
    );
    for (const route of manifest.extensions?.routes ?? []) {
      if (!route.permission || !declaredPermissions.has(route.permission)) {
        throw new BadRequestException(
          `El plugin "${manifest.key}" intenta registrar la ruta "${route.path}" con un permiso no declarado (${route.permission}).`,
        );
      }
    }
    for (const slot of manifest.extensions?.uiSlots ?? []) {
      if (slot.permission && !declaredPermissions.has(slot.permission)) {
        throw new BadRequestException(
          `El plugin "${manifest.key}" intenta registrar el slot UI "${slot.slot}" con un permiso no declarado (${slot.permission}).`,
        );
      }
    }
  }

  listRegistered(): PluginManifest[] {
    return Array.from(this.manifests.values());
  }

  getRegistered(pluginKey: string): PluginManifest | undefined {
    return this.manifests.get(pluginKey);
  }

  /**
   * Devuelve únicamente los puntos de extensión autorizados para los plugins activos.
   */
  getAuthorizedExtensions(
    activePluginKeys: string[],
  ): Record<string, PluginExtensionPoints> {
    const out: Record<string, PluginExtensionPoints> = {};
    for (const key of activePluginKeys) {
      const manifest = this.manifests.get(key);
      if (manifest) out[key] = manifest.extensions;
    }
    return out;
  }

  async syncCatalogToDatabase(): Promise<void> {
    const manifests = this.listRegistered();
    if (!manifests.length) return;

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const m of manifests) {
        await client.query(
          `INSERT INTO erp_plugins (
             plugin_key, name, version, description, category, icon, developer,
             erp_compatibility, capabilities, config_schema, extensions, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, now())
           ON CONFLICT (plugin_key) DO UPDATE SET
             name = EXCLUDED.name,
             version = EXCLUDED.version,
             description = EXCLUDED.description,
             category = EXCLUDED.category,
             icon = EXCLUDED.icon,
             developer = EXCLUDED.developer,
             erp_compatibility = EXCLUDED.erp_compatibility,
             capabilities = EXCLUDED.capabilities,
             config_schema = EXCLUDED.config_schema,
             extensions = EXCLUDED.extensions,
             updated_at = now()`,
          [
            m.key,
            m.name,
            m.version,
            m.description,
            m.category,
            m.icon,
            m.developer,
            m.erpCompatibility,
            JSON.stringify(m.capabilities ?? []),
            JSON.stringify(m.configSchema ?? []),
            JSON.stringify(
              m.extensions ?? {
                routes: [],
                services: [],
                scheduledTasks: [],
                uiSlots: [],
              },
            ),
          ],
        );

        await client.query(
          `DELETE FROM plugin_dependencies WHERE plugin_key = $1`,
          [m.key],
        );
        for (const dep of m.dependencies ?? []) {
          await client.query(
            `INSERT INTO plugin_dependencies (plugin_key, depends_on_key, min_version, is_optional)
             VALUES ($1, $2, $3, $4)`,
            [
              m.key,
              dep.pluginKey,
              dep.minVersion ?? null,
              Boolean(dep.optional),
            ],
          );
        }

        await client.query(
          `DELETE FROM plugin_required_permissions WHERE plugin_key = $1`,
          [m.key],
        );
        for (const perm of m.requiredPermissions ?? []) {
          await client.query(
            `INSERT INTO plugin_required_permissions (plugin_key, permission_key, reason)
             VALUES ($1, $2, $3)`,
            [m.key, perm.permissionKey, perm.reason ?? ''],
          );
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      this.logger.warn(
        `No se pudo sincronizar el catálogo de plugins en BD: ${(error as Error).message}`,
      );
    } finally {
      client.release();
    }
  }
}
