import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { QueryResult, QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';
import {
  ERP_CORE_VERSION,
  PluginCategory,
  PluginConfigField,
  PluginDependency,
  PluginExtensionPoints,
  PluginHistoryEventType,
  PluginManifest,
  PluginPermissionRequest,
  PluginStatus,
} from './plugin.contracts';
import { PluginCoreBridgeService } from './plugin-core-bridge.service';
import { PluginRegistryService } from './plugin-registry.service';
import {
  PluginSecurityScannerService,
  ScanCheckStep,
  ScanFinding,
  ScanStatus,
} from './plugin-security-scanner.service';
import { compareSemver, satisfiesSemverRange } from './semver.util';

const KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MASKED_SECRET = '••••••••';

export interface PluginSubmissionRow {
  id: string;
  file_name: string;
  file_size: number;
  sha256: string;
  plugin_key: string | null;
  plugin_name: string | null;
  plugin_version: string | null;
  status: ScanStatus;
  summary: string;
  checks: ScanCheckStep[];
  findings: ScanFinding[];
  submitted_by_name: string;
  created_at: string;
}

interface ErpPluginRow {
  plugin_key: string;
  name: string;
  version: string;
  description: string | null;
  category: string | null;
  icon: string | null;
  developer: string;
  erp_compatibility: string | null;
  capabilities: unknown;
  config_schema: unknown;
  extensions: unknown;
}

interface PluginDependencyRow {
  plugin_key: string;
  depends_on_key: string;
  min_version: string | null;
  is_optional: boolean;
}

interface PluginPermissionRow {
  plugin_key: string;
  permission_key: string;
  reason: string | null;
}

interface CompanyPluginRow {
  id: string;
  plugin_key: string;
  installed_version: string;
  status: string;
  config: Record<string, unknown> | null;
  granted_permissions: string[] | null;
  manifest_snapshot: Record<string, unknown> | null;
  installed_at: string;
  activated_at: string | null;
  deactivated_at: string | null;
  updated_at: string;
}

export interface PluginHistoryRow {
  id: string;
  event_type: PluginHistoryEventType;
  from_version: string | null;
  to_version: string | null;
  details: Record<string, unknown>;
  created_at: string;
  actor_name: string;
}

interface SqlClient {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
}

export interface PluginCatalogRecord {
  key: string;
  name: string;
  version: string;
  description: string;
  category: string;
  icon: string;
  developer: string;
  erp_compatibility: string;
  compatible: boolean;
  capabilities: string[];
  dependencies: Array<
    PluginDependency & {
      satisfied: boolean;
      active: boolean;
      installed_version: string | null;
    }
  >;
  required_permissions: PluginPermissionRequest[];
  config_schema: PluginConfigField[];
  extensions: PluginExtensionPoints;
  status: PluginStatus;
  installed_version: string | null;
  granted_permissions: string[];
  installed_at: string | null;
  activated_at: string | null;
  deactivated_at: string | null;
  has_config: boolean;
  /** true = trae código que el ERP ejecuta (plugins del sistema); false = paquete subido: solo queda registrado. */
  runs_code: boolean;
}

/** Filtro SQL (parámetro $1 = empresa): núcleo para todos, paquetes subidos solo para su dueña. */
const VISIBLE_PLUGIN = `(erp_plugins.source_type <> 'uploaded_package' OR erp_plugins.owner_company_id = $1)`;

const DEFAULT_EXTENSIONS: PluginExtensionPoints = {
  routes: [],
  services: [],
  scheduledTasks: [],
  uiSlots: [],
};

@Injectable()
export class PluginsService {
  private readonly logger = new Logger(PluginsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly registry: PluginRegistryService,
    private readonly bridgeFactory: PluginCoreBridgeService,
    private readonly scanner: PluginSecurityScannerService,
  ) {}

  private assertKey(pluginKey: string) {
    if (!KEY_RE.test(pluginKey)) {
      throw new BadRequestException('Identificador de plugin inválido.');
    }
  }

  /**
   * Catálogo visible para una empresa: los plugins del núcleo más los paquetes que ESA empresa subió (D74).
   * Los paquetes de otras empresas no se ven ni se pueden instalar.
   */
  private async loadCatalogMap(companyId: string): Promise<Map<string, PluginManifest>> {
    const map = new Map<string, PluginManifest>();
    for (const m of this.registry.listRegistered()) {
      map.set(m.key, m);
    }

    const [pluginsRes, depsRes, permsRes] = await Promise.all([
      this.db.query(
        `SELECT plugin_key, name, version, description, category, icon, developer,
                erp_compatibility, capabilities, config_schema, extensions
         FROM erp_plugins
         WHERE ${VISIBLE_PLUGIN}
         ORDER BY name`,
        [companyId],
      ),
      this.db.query(
        `SELECT d.plugin_key, d.depends_on_key, d.min_version, d.is_optional
         FROM plugin_dependencies d JOIN erp_plugins ON erp_plugins.plugin_key = d.plugin_key
         WHERE ${VISIBLE_PLUGIN}`,
        [companyId],
      ),
      this.db.query(
        `SELECT r.plugin_key, r.permission_key, r.reason
         FROM plugin_required_permissions r JOIN erp_plugins ON erp_plugins.plugin_key = r.plugin_key
         WHERE ${VISIBLE_PLUGIN}`,
        [companyId],
      ),
    ]);

    const pluginRows = pluginsRes.rows as ErpPluginRow[];
    const depRows = depsRes.rows as PluginDependencyRow[];
    const permRows = permsRes.rows as PluginPermissionRow[];

    const depsByPlugin = new Map<string, PluginDependency[]>();
    for (const r of depRows) {
      const list = depsByPlugin.get(r.plugin_key) ?? [];
      list.push({
        pluginKey: r.depends_on_key,
        minVersion: r.min_version ?? undefined,
        optional: Boolean(r.is_optional),
      });
      depsByPlugin.set(r.plugin_key, list);
    }

    const permsByPlugin = new Map<string, PluginPermissionRequest[]>();
    for (const r of permRows) {
      const list = permsByPlugin.get(r.plugin_key) ?? [];
      list.push({ permissionKey: r.permission_key, reason: r.reason ?? '' });
      permsByPlugin.set(r.plugin_key, list);
    }

    for (const r of pluginRows) {
      if (map.has(r.plugin_key)) continue;
      map.set(r.plugin_key, {
        key: r.plugin_key,
        name: r.name,
        version: r.version,
        description: r.description ?? '',
        category: (r.category as PluginCategory) ?? 'other',
        icon: r.icon ?? 'Puzzle',
        developer: r.developer,
        erpCompatibility: r.erp_compatibility ?? '>=1.0.0 <2.0.0',
        capabilities: Array.isArray(r.capabilities)
          ? (r.capabilities as string[])
          : [],
        dependencies: depsByPlugin.get(r.plugin_key) ?? [],
        requiredPermissions: permsByPlugin.get(r.plugin_key) ?? [],
        configSchema: Array.isArray(r.config_schema)
          ? (r.config_schema as PluginConfigField[])
          : [],
        extensions:
          r.extensions && typeof r.extensions === 'object'
            ? (r.extensions as PluginExtensionPoints)
            : DEFAULT_EXTENSIONS,
      });
    }

    return map;
  }

  private async loadCompanyRows(
    companyId: string,
  ): Promise<Map<string, CompanyPluginRow>> {
    const res = await this.db.query(
      `SELECT id, plugin_key, installed_version, status, config, granted_permissions,
              manifest_snapshot, installed_at, activated_at, deactivated_at, updated_at
       FROM company_plugins
       WHERE company_id = $1
       ORDER BY installed_at DESC`,
      [companyId],
    );
    const rows = res.rows as CompanyPluginRow[];
    return new Map<string, CompanyPluginRow>(
      rows.map((r) => [r.plugin_key, r]),
    );
  }

  private toCatalogRecord(
    manifest: PluginManifest,
    installedRow: CompanyPluginRow | undefined,
    installedMap: Map<string, CompanyPluginRow>,
  ): PluginCatalogRecord {
    const status: PluginStatus = installedRow
      ? (installedRow.status as PluginStatus)
      : 'available';
    const deps = (manifest.dependencies ?? []).map((dep) => {
      const depRow = installedMap.get(dep.pluginKey);
      const minOk =
        !dep.minVersion ||
        Boolean(
          depRow?.installed_version &&
          compareSemver(depRow.installed_version, dep.minVersion) >= 0,
        );
      return {
        ...dep,
        satisfied: Boolean(depRow && minOk),
        active: Boolean(depRow && depRow.status === 'active' && minOk),
        installed_version: depRow?.installed_version ?? null,
      };
    });

    return {
      key: manifest.key,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      category: manifest.category,
      icon: manifest.icon,
      developer: manifest.developer,
      erp_compatibility: manifest.erpCompatibility,
      compatible: satisfiesSemverRange(
        ERP_CORE_VERSION,
        manifest.erpCompatibility,
      ),
      capabilities: manifest.capabilities ?? [],
      dependencies: deps,
      required_permissions: manifest.requiredPermissions ?? [],
      config_schema: manifest.configSchema ?? [],
      extensions: manifest.extensions ?? DEFAULT_EXTENSIONS,
      status,
      installed_version: installedRow?.installed_version ?? null,
      granted_permissions: Array.isArray(installedRow?.granted_permissions)
        ? installedRow.granted_permissions
        : [],
      installed_at: installedRow?.installed_at ?? null,
      activated_at: installedRow?.activated_at ?? null,
      deactivated_at: installedRow?.deactivated_at ?? null,
      has_config: (manifest.configSchema ?? []).length > 0,
      runs_code: Boolean(this.registry.getRegistered(manifest.key)),
    };
  }

  private resolveManifest(
    pluginKey: string,
    catalogMap: Map<string, PluginManifest>,
    installedRow?: CompanyPluginRow,
  ): PluginManifest | null {
    const fromCatalog = catalogMap.get(pluginKey);
    if (fromCatalog) return fromCatalog;
    const snap = installedRow?.manifest_snapshot;
    if (snap && typeof snap === 'object' && typeof snap.key === 'string') {
      return snap as unknown as PluginManifest;
    }
    return null;
  }

  private async recordHistory(
    client: SqlClient,
    params: {
      companyId: string;
      pluginKey: string;
      eventType: PluginHistoryEventType;
      fromVersion?: string | null;
      toVersion?: string | null;
      details?: Record<string, unknown>;
      actorId: string;
    },
  ) {
    await client.query(
      `INSERT INTO plugin_history (company_id, plugin_key, event_type, from_version, to_version, details, actor_id)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        params.companyId,
        params.pluginKey,
        params.eventType,
        params.fromVersion ?? null,
        params.toVersion ?? null,
        JSON.stringify(params.details ?? {}),
        params.actorId,
      ],
    );
  }

  private async writeAudit(
    client: SqlClient,
    companyId: string,
    actorId: string,
    action: string,
    pluginKey: string,
    changes: unknown,
  ) {
    await client.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes)
       VALUES ($1, $2, $3, 'erp.plugin', $4, 200, $5::jsonb)`,
      [companyId, actorId, action, pluginKey, JSON.stringify(changes)],
    );
  }

  private async runLifecycleSafely(
    hookName: 'onInstall' | 'onActivate' | 'onDeactivate' | 'onUninstall',
    manifest: PluginManifest,
    companyId: string,
    actorId: string,
    grantedPermissions: string[],
  ): Promise<string | null> {
    const lifecycle = manifest.lifecycle;
    if (!lifecycle?.[hookName]) return null;
    const bridge = this.bridgeFactory.createBridge({
      companyId,
      actorId,
      pluginKey: manifest.key,
      declaredPermissions: (manifest.requiredPermissions ?? []).map(
        (p) => p.permissionKey,
      ),
      grantedPermissions,
      schema: manifest.configSchema ?? [],
    });
    try {
      await lifecycle[hookName](bridge);
      return null;
    } catch (error) {
      const msg = (error as Error).message || 'Error en hook de ciclo de vida';
      this.logger.warn(
        `Hook ${hookName} del plugin ${manifest.key} falló de forma aislada: ${msg}`,
      );
      return msg;
    }
  }

  async listSubmissions(companyId: string): Promise<PluginSubmissionRow[]> {
    const res = await this.db.query(
      `SELECT ps.id, ps.file_name, ps.file_size, ps.sha256, ps.plugin_key, ps.plugin_name,
              ps.plugin_version, ps.status, ps.summary, ps.checks, ps.findings, ps.created_at,
              COALESCE(u.full_name, u.username, 'Sistema') submitted_by_name
       FROM plugin_submissions ps
       LEFT JOIN users u ON u.id = ps.submitted_by
       WHERE ps.company_id = $1
       ORDER BY ps.created_at DESC
       LIMIT 30`,
      [companyId],
    );
    return res.rows as PluginSubmissionRow[];
  }

  async submitPackage(
    companyId: string,
    actorId: string,
    body: {
      file_name?: unknown;
      content_base64?: unknown;
      content_text?: unknown;
    },
  ): Promise<PluginSubmissionRow> {
    const scan = await this.scanner.scanPackage({
      fileName: body?.file_name,
      contentBase64: body?.content_base64,
      contentText: body?.content_text,
    });

    let finalStatus: ScanStatus = scan.status;
    let finalSummary = scan.summary;
    const finalFindings: ScanFinding[] = [...scan.findings];
    const finalChecks: ScanCheckStep[] = [...scan.checks];

    if (finalStatus === 'accepted' && scan.manifest) {
      if (this.registry.getRegistered(scan.manifest.key)) {
        finalStatus = 'rejected';
        finalSummary = `El identificador "${scan.manifest.key}" pertenece a un plugin reservado del núcleo.`;
        finalFindings.push({
          code: 'CORE_KEY_CONFLICT',
          severity: 'high',
          category: 'manifest_error',
          message: finalSummary,
        });
      }
    }

    const client = await this.db.getPool().connect();
    let insertedId: string;
    try {
      await client.query('BEGIN');

      if (finalStatus === 'accepted' && scan.manifest) {
        const m = scan.manifest;
        const existingRes = await client.query(
          `SELECT version, source_type, owner_company_id FROM erp_plugins WHERE plugin_key = $1 FOR UPDATE`,
          [m.key],
        );
        const existing = existingRes.rows[0] as
          | { version: string; source_type: string; owner_company_id: string | null }
          | undefined;
        const existingVersion = existing?.version;
        if (
          existing &&
          (existing.source_type !== 'uploaded_package' || existing.owner_company_id !== companyId)
        ) {
          // D74: el identificador ya lo usa un plugin del sistema o un paquete de otra empresa. No se dice cuál.
          finalStatus = 'rejected';
          finalSummary = `El identificador "${m.key}" ya está en uso. Cambia el campo "key" del paquete por uno propio.`;
          finalFindings.push({
            code: 'PLUGIN_KEY_TAKEN',
            severity: 'high',
            category: 'manifest_error',
            message: finalSummary,
          });
        } else if (existingVersion && compareSemver(m.version, existingVersion) < 0) {
          finalStatus = 'rejected';
          finalSummary = `La versión subida (${m.version}) es menor que la registrada actualmente (${existingVersion}).`;
          finalFindings.push({
            code: 'VERSION_DOWNGRADE_BLOCKED',
            severity: 'medium',
            category: 'compatibility',
            message: finalSummary,
          });
        } else {
          await client.query(
            `INSERT INTO erp_plugins (
               plugin_key, name, version, description, category, icon, developer,
               erp_compatibility, capabilities, config_schema, extensions, source_type, package_sha256, owner_company_id, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, 'uploaded_package', $12, $13, now())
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
               source_type = 'uploaded_package',
               package_sha256 = EXCLUDED.package_sha256,
               updated_at = now()
             WHERE erp_plugins.owner_company_id = EXCLUDED.owner_company_id`,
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
              JSON.stringify(m.extensions ?? DEFAULT_EXTENSIONS),
              scan.sha256,
              companyId,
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
      }

      const subRes = await client.query(
        `INSERT INTO plugin_submissions (
           company_id, file_name, file_size, sha256, plugin_key, plugin_name, plugin_version,
           status, summary, checks, findings, manifest_payload, submitted_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12::jsonb, $13)
         RETURNING id`,
        [
          companyId,
          scan.fileName,
          scan.fileSize,
          scan.sha256,
          scan.pluginKey,
          scan.pluginName,
          scan.pluginVersion,
          finalStatus,
          finalSummary,
          JSON.stringify(finalChecks),
          JSON.stringify(finalFindings),
          finalStatus === 'accepted' && scan.manifest
            ? JSON.stringify(scan.manifest)
            : null,
          actorId,
        ],
      );
      insertedId = (subRes.rows[0] as { id: string }).id;

      await this.writeAudit(
        client,
        companyId,
        actorId,
        `plugin.submit.${finalStatus}`,
        scan.pluginKey ?? scan.fileName,
        {
          sha256: scan.sha256,
          status: finalStatus,
          findings_count: finalFindings.length,
        },
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const list = await this.listSubmissions(companyId);
    const created = list.find((s) => s.id === insertedId);
    if (!created)
      throw new NotFoundException('Registro de verificación no encontrado.');
    return created;
  }

  async deleteSubmission(companyId: string, submissionId: string) {
    if (!UUID_RE.test(submissionId)) {
      throw new BadRequestException('Identificador de revisión inválido.');
    }
    const res = await this.db.query(
      `DELETE FROM plugin_submissions WHERE id = $1 AND company_id = $2`,
      [submissionId, companyId],
    );
    if (!res.rowCount) {
      throw new NotFoundException('Registro de verificación no encontrado.');
    }
    return { ok: true, id: submissionId };
  }

  async overview(companyId: string) {
    const [catalogMap, companyMap, submissions] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
      this.listSubmissions(companyId),
    ]);

    const allKeys = new Set<string>([
      ...catalogMap.keys(),
      ...companyMap.keys(),
    ]);
    const catalog: PluginCatalogRecord[] = [];
    for (const key of allKeys) {
      const installedRow = companyMap.get(key);
      const manifest = this.resolveManifest(key, catalogMap, installedRow);
      if (!manifest) continue;
      catalog.push(this.toCatalogRecord(manifest, installedRow, companyMap));
    }

    catalog.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const installed = catalog.filter((p) => p.status !== 'available');
    const activeCount = installed.filter((p) => p.status === 'active').length;

    return {
      erp_version: ERP_CORE_VERSION,
      summary: {
        catalog_count: catalog.length,
        installed_count: installed.length,
        active_count: activeCount,
      },
      catalog,
      installed,
      submissions,
    };
  }

  async detail(companyId: string, pluginKey: string) {
    this.assertKey(pluginKey);
    const [catalogMap, companyMap, historyRes] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
      this.db.query(
        `SELECT h.id, h.event_type, h.from_version, h.to_version, h.details, h.created_at,
                COALESCE(u.full_name, u.username, 'Sistema') actor_name
         FROM plugin_history h
         LEFT JOIN users u ON u.id = h.actor_id
         WHERE h.company_id = $1 AND h.plugin_key = $2
         ORDER BY h.created_at DESC
         LIMIT 50`,
        [companyId, pluginKey],
      ),
    ]);
    const historyRows = historyRes.rows as PluginHistoryRow[];

    const installedRow = companyMap.get(pluginKey);
    const manifest = this.resolveManifest(pluginKey, catalogMap, installedRow);
    if (!manifest) {
      throw new NotFoundException(
        'Plugin no encontrado en el catálogo ni en la empresa.',
      );
    }

    const record = this.toCatalogRecord(manifest, installedRow, companyMap);
    const dependents: Array<{
      key: string;
      name: string;
      status: PluginStatus;
      optional: boolean;
    }> = [];
    for (const [otherKey, otherRow] of companyMap.entries()) {
      if (otherKey === pluginKey) continue;
      const otherManifest = this.resolveManifest(
        otherKey,
        catalogMap,
        otherRow,
      );
      const dep = otherManifest?.dependencies?.find(
        (d) => d.pluginKey === pluginKey,
      );
      if (dep) {
        dependents.push({
          key: otherKey,
          name: otherManifest?.name ?? otherKey,
          status: otherRow.status as PluginStatus,
          optional: Boolean(dep.optional),
        });
      }
    }

    return {
      ...record,
      config: this.bridgeFactory.maskConfigForClient(
        installedRow?.config,
        manifest.configSchema ?? [],
      ),
      dependents,
      history: historyRows,
    };
  }

  async install(
    companyId: string,
    actorId: string,
    pluginKey: string,
    acceptedPermissions: unknown,
  ) {
    this.assertKey(pluginKey);
    const [catalogMap, companyMap] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
    ]);
    const manifest = catalogMap.get(pluginKey);
    if (!manifest) {
      throw new NotFoundException(
        'El plugin solicitado no existe en el registro oficial del ERP.',
      );
    }
    if (companyMap.has(pluginKey)) {
      throw new ConflictException(
        'Este plugin ya está instalado en la empresa.',
      );
    }
    if (!satisfiesSemverRange(ERP_CORE_VERSION, manifest.erpCompatibility)) {
      throw new BadRequestException(
        `El plugin "${manifest.name}" requiere ERP ${manifest.erpCompatibility}, incompatible con la versión actual (${ERP_CORE_VERSION}).`,
      );
    }

    const missingDeps: string[] = [];
    for (const dep of manifest.dependencies ?? []) {
      if (dep.optional) continue;
      const depRow = companyMap.get(dep.pluginKey);
      if (!depRow) {
        missingDeps.push(dep.pluginKey);
        continue;
      }
      if (
        dep.minVersion &&
        compareSemver(depRow.installed_version, dep.minVersion) < 0
      ) {
        missingDeps.push(`${dep.pluginKey} (>=${dep.minVersion})`);
      }
    }
    if (missingDeps.length) {
      throw new ConflictException(
        `Instala primero las dependencias requeridas: ${missingDeps.join(', ')}.`,
      );
    }

    const requiredKeys = (manifest.requiredPermissions ?? []).map(
      (p) => p.permissionKey,
    );
    const acceptedList = Array.isArray(acceptedPermissions)
      ? acceptedPermissions.filter((x): x is string => typeof x === 'string')
      : [];
    const missingPerms = requiredKeys.filter((k) => !acceptedList.includes(k));
    if (missingPerms.length) {
      throw new BadRequestException(
        `Debes revisar y aprobar todos los permisos solicitados antes de instalar (${missingPerms.join(', ')}).`,
      );
    }

    const defaults: Record<string, unknown> = {};
    for (const field of manifest.configSchema ?? []) {
      if (field.defaultValue !== undefined) {
        defaults[field.key] = field.defaultValue;
      }
    }

    const snapshot = {
      ...manifest,
      lifecycle: undefined,
    };

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO company_plugins (
           company_id, plugin_key, installed_version, status, config, granted_permissions, manifest_snapshot, installed_by
         ) VALUES ($1, $2, $3, 'installed', $4::jsonb, $5::text[], $6::jsonb, $7)`,
        [
          companyId,
          pluginKey,
          manifest.version,
          JSON.stringify(defaults),
          requiredKeys,
          JSON.stringify(snapshot),
          actorId,
        ],
      );
      await this.recordHistory(client, {
        companyId,
        pluginKey,
        eventType: 'installed',
        toVersion: manifest.version,
        details: { granted_permissions: requiredKeys },
        actorId,
      });
      await this.writeAudit(
        client,
        companyId,
        actorId,
        'plugin.install',
        pluginKey,
        {
          version: manifest.version,
          granted_permissions: requiredKeys,
        },
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await this.runLifecycleSafely(
      'onInstall',
      manifest,
      companyId,
      actorId,
      requiredKeys,
    );
    return this.detail(companyId, pluginKey);
  }

  async activate(companyId: string, actorId: string, pluginKey: string) {
    this.assertKey(pluginKey);
    const [catalogMap, companyMap] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
    ]);
    const row = companyMap.get(pluginKey);
    if (!row) {
      throw new NotFoundException('El plugin no está instalado en la empresa.');
    }
    if (row.status === 'active') return this.detail(companyId, pluginKey);

    const manifest = this.resolveManifest(pluginKey, catalogMap, row);
    if (!manifest) {
      throw new NotFoundException('No se encontró el manifiesto del plugin.');
    }
    if (!satisfiesSemverRange(ERP_CORE_VERSION, manifest.erpCompatibility)) {
      throw new BadRequestException(
        `El plugin "${manifest.name}" es incompatible con la versión del ERP (${ERP_CORE_VERSION}).`,
      );
    }

    const inactiveDeps: string[] = [];
    for (const dep of manifest.dependencies ?? []) {
      if (dep.optional) continue;
      const depRow = companyMap.get(dep.pluginKey);
      if (!depRow || depRow.status !== 'active') {
        inactiveDeps.push(dep.pluginKey);
      }
    }
    if (inactiveDeps.length) {
      throw new ConflictException(
        `Activa primero las dependencias requeridas: ${inactiveDeps.join(', ')}.`,
      );
    }

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE company_plugins SET status = 'active', activated_at = now(), updated_at = now()
         WHERE company_id = $1 AND plugin_key = $2`,
        [companyId, pluginKey],
      );
      await this.recordHistory(client, {
        companyId,
        pluginKey,
        eventType: 'activated',
        toVersion: row.installed_version,
        actorId,
      });
      await this.writeAudit(
        client,
        companyId,
        actorId,
        'plugin.activate',
        pluginKey,
        {
          version: row.installed_version,
        },
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await this.runLifecycleSafely(
      'onActivate',
      manifest,
      companyId,
      actorId,
      row.granted_permissions ?? [],
    );
    return this.detail(companyId, pluginKey);
  }

  async deactivate(companyId: string, actorId: string, pluginKey: string) {
    this.assertKey(pluginKey);
    const [catalogMap, companyMap] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
    ]);
    const row = companyMap.get(pluginKey);
    if (!row) {
      throw new NotFoundException('El plugin no está instalado en la empresa.');
    }
    if (row.status === 'disabled') return this.detail(companyId, pluginKey);

    const blockingDependents: string[] = [];
    for (const [otherKey, otherRow] of companyMap.entries()) {
      if (otherKey === pluginKey || otherRow.status !== 'active') continue;
      const otherManifest = this.resolveManifest(
        otherKey,
        catalogMap,
        otherRow,
      );
      const dep = otherManifest?.dependencies?.find(
        (d) => d.pluginKey === pluginKey && !d.optional,
      );
      if (dep) blockingDependents.push(otherManifest?.name ?? otherKey);
    }
    if (blockingDependents.length) {
      throw new ConflictException(
        `No se puede desactivar porque otros plugins activos dependen de este: ${blockingDependents.join(', ')}.`,
      );
    }

    const manifest = this.resolveManifest(pluginKey, catalogMap, row);

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE company_plugins SET status = 'disabled', deactivated_at = now(), updated_at = now()
         WHERE company_id = $1 AND plugin_key = $2`,
        [companyId, pluginKey],
      );
      await this.recordHistory(client, {
        companyId,
        pluginKey,
        eventType: 'deactivated',
        toVersion: row.installed_version,
        actorId,
      });
      await this.writeAudit(
        client,
        companyId,
        actorId,
        'plugin.deactivate',
        pluginKey,
        {
          version: row.installed_version,
        },
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    if (manifest) {
      await this.runLifecycleSafely(
        'onDeactivate',
        manifest,
        companyId,
        actorId,
        row.granted_permissions ?? [],
      );
    }
    return this.detail(companyId, pluginKey);
  }

  private toTrimmedString(raw: unknown): string {
    if (typeof raw === 'string') return raw.trim();
    if (typeof raw === 'number' || typeof raw === 'boolean') {
      return String(raw).trim();
    }
    return '';
  }

  private validateConfigInput(
    schema: PluginConfigField[],
    incoming: Record<string, unknown>,
    existing: Record<string, unknown>,
  ): { nextConfig: Record<string, unknown>; changedKeys: string[] } {
    const next: Record<string, unknown> = { ...existing };
    const changedKeys: string[] = [];

    for (const field of schema) {
      const hasIncoming = Object.keys(incoming).includes(field.key);
      if (!hasIncoming) {
        if (
          field.required &&
          (next[field.key] === undefined || next[field.key] === '')
        ) {
          throw new BadRequestException(
            `El campo "${field.label}" es obligatorio.`,
          );
        }
        continue;
      }

      const raw = incoming[field.key];
      if (field.type === 'secret') {
        const str = this.toTrimmedString(raw);
        if (str === MASKED_SECRET && existing[field.key]) continue;
        if (!str) {
          if (field.required) {
            throw new BadRequestException(
              `El campo "${field.label}" es obligatorio.`,
            );
          }
          next[field.key] = '';
        } else {
          next[field.key] = this.bridgeFactory.encryptSecret(str);
        }
        changedKeys.push(field.key);
        continue;
      }

      if (field.type === 'boolean') {
        next[field.key] = Boolean(raw);
        changedKeys.push(field.key);
        continue;
      }

      if (field.type === 'number') {
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          throw new BadRequestException(
            `El campo "${field.label}" debe ser un número válido.`,
          );
        }
        next[field.key] = num;
        changedKeys.push(field.key);
        continue;
      }

      const str = this.toTrimmedString(raw);
      if (field.required && !str) {
        throw new BadRequestException(
          `El campo "${field.label}" es obligatorio.`,
        );
      }
      if (field.type === 'select' && str && field.options?.length) {
        if (!field.options.some((opt) => opt.value === str)) {
          throw new BadRequestException(
            `Opción inválida para "${field.label}".`,
          );
        }
      }
      next[field.key] = str;
      changedKeys.push(field.key);
    }

    return { nextConfig: next, changedKeys };
  }

  async updateConfig(
    companyId: string,
    actorId: string,
    pluginKey: string,
    body: Record<string, unknown>,
  ) {
    this.assertKey(pluginKey);
    const [catalogMap, companyMap] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
    ]);
    const row = companyMap.get(pluginKey);
    if (!row) {
      throw new NotFoundException('El plugin no está instalado en la empresa.');
    }

    const manifest = this.resolveManifest(pluginKey, catalogMap, row);
    const schema = manifest?.configSchema ?? [];
    if (!schema.length) {
      throw new BadRequestException(
        'Este plugin no declara parámetros configurables.',
      );
    }

    const nestedConfig: unknown = body?.config;
    const incoming: Record<string, unknown> =
      nestedConfig && typeof nestedConfig === 'object'
        ? (nestedConfig as Record<string, unknown>)
        : (body ?? {});
    const { nextConfig, changedKeys } = this.validateConfigInput(
      schema,
      incoming,
      row.config ?? {},
    );

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE company_plugins SET config = $3::jsonb, updated_at = now() WHERE company_id = $1 AND plugin_key = $2`,
        [companyId, pluginKey, JSON.stringify(nextConfig)],
      );
      await this.recordHistory(client, {
        companyId,
        pluginKey,
        eventType: 'configured',
        toVersion: row.installed_version,
        details: { updated_keys: changedKeys },
        actorId,
      });
      await this.writeAudit(
        client,
        companyId,
        actorId,
        'plugin.configure',
        pluginKey,
        { updated_keys: changedKeys },
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    return this.detail(companyId, pluginKey);
  }

  async uninstall(
    companyId: string,
    actorId: string,
    pluginKey: string,
    confirmed: boolean,
  ) {
    this.assertKey(pluginKey);
    if (!confirmed) {
      throw new BadRequestException(
        'Confirma explícitamente la desinstalación del plugin.',
      );
    }

    const [catalogMap, companyMap] = await Promise.all([
      this.loadCatalogMap(companyId),
      this.loadCompanyRows(companyId),
    ]);
    const row = companyMap.get(pluginKey);
    if (!row) {
      throw new NotFoundException('El plugin no está instalado en la empresa.');
    }

    const blockingDependents: string[] = [];
    for (const [otherKey, otherRow] of companyMap.entries()) {
      if (otherKey === pluginKey) continue;
      const otherManifest = this.resolveManifest(
        otherKey,
        catalogMap,
        otherRow,
      );
      const dep = otherManifest?.dependencies?.find(
        (d) => d.pluginKey === pluginKey && !d.optional,
      );
      if (dep) blockingDependents.push(otherManifest?.name ?? otherKey);
    }
    if (blockingDependents.length) {
      throw new ConflictException(
        `No se puede desinstalar porque otros plugins instalados dependen de este: ${blockingDependents.join(', ')}. Desinstala o resuelve esas dependencias primero.`,
      );
    }

    const manifest = this.resolveManifest(pluginKey, catalogMap, row);
    if (manifest) {
      if (row.status === 'active') {
        await this.runLifecycleSafely(
          'onDeactivate',
          manifest,
          companyId,
          actorId,
          row.granted_permissions ?? [],
        );
      }
      await this.runLifecycleSafely(
        'onUninstall',
        manifest,
        companyId,
        actorId,
        row.granted_permissions ?? [],
      );
    }

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM company_plugins WHERE company_id = $1 AND plugin_key = $2`,
        [companyId, pluginKey],
      );
      await this.recordHistory(client, {
        companyId,
        pluginKey,
        eventType: 'uninstalled',
        fromVersion: row.installed_version,
        actorId,
      });
      await this.writeAudit(
        client,
        companyId,
        actorId,
        'plugin.uninstall',
        pluginKey,
        {
          version: row.installed_version,
        },
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    return { ok: true, plugin_key: pluginKey };
  }
}
