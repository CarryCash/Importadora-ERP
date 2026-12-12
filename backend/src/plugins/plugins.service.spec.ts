import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PluginManifest } from './plugin.contracts';
import { PluginCoreBridgeService } from './plugin-core-bridge.service';
import { PluginRegistryService } from './plugin-registry.service';
import { PluginSecurityScannerService } from './plugin-security-scanner.service';
import { PluginsService } from './plugins.service';
import { compareSemver, satisfiesSemverRange } from './semver.util';

describe('Plugins Architecture', () => {
  const sampleManifest = (
    overrides: Partial<PluginManifest> = {},
  ): PluginManifest => ({
    key: 'sample-ext',
    name: 'Extensión de prueba',
    version: '1.2.0',
    description: 'Módulo de prueba desacoplado',
    category: 'productivity',
    icon: 'Puzzle',
    developer: 'Importadora ERP',
    erpCompatibility: '>=1.0.0 <2.0.0',
    capabilities: ['Slot de prueba'],
    dependencies: [],
    requiredPermissions: [
      { permissionKey: 'reports.read', reason: 'Leer reportes' },
    ],
    configSchema: [
      {
        key: 'mode',
        label: 'Modo',
        type: 'select',
        required: true,
        defaultValue: 'test',
        options: [
          { value: 'test', label: 'Pruebas' },
          { value: 'prod', label: 'Producción' },
        ],
      },
      { key: 'apiKey', label: 'Clave API', type: 'secret', required: false },
    ],
    extensions: {
      routes: [
        {
          method: 'GET',
          path: '/api/ext/sample-ext/status',
          permission: 'reports.read',
        },
      ],
      services: ['SampleService'],
      scheduledTasks: [],
      uiSlots: [
        {
          slot: 'reports.extra',
          label: 'Ver extra',
          path: '/ext/sample',
          permission: 'reports.read',
        },
      ],
    },
    ...overrides,
  });

  it('evaluates semantic versions and compatibility ranges accurately', () => {
    expect(compareSemver('1.2.0', '1.1.9')).toBe(1);
    expect(satisfiesSemverRange('1.0.0', '>=1.0.0 <2.0.0')).toBe(true);
    expect(satisfiesSemverRange('2.0.0', '>=1.0.0 <2.0.0')).toBe(false);
    expect(satisfiesSemverRange('1.4.2', '^1.2.0')).toBe(true);
    expect(satisfiesSemverRange('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfiesSemverRange('1.2.5', '~1.2.0')).toBe(true);
    expect(satisfiesSemverRange('1.3.0', '~1.2.0')).toBe(false);
  });

  it('starts with an empty registry and blocks undeclared extension permissions', () => {
    const db = {
      query: jest.fn(),
      getPool: jest.fn(),
    } as unknown as DatabaseService;
    const registry = new PluginRegistryService(db);

    expect(registry.listRegistered()).toEqual([]);

    expect(() =>
      registry.register(
        sampleManifest({
          extensions: {
            routes: [
              {
                method: 'POST',
                path: '/api/ext/sample-ext/bypass',
                permission: 'accounting.manage',
              },
            ],
            services: [],
            scheduledTasks: [],
            uiSlots: [],
          },
        }),
      ),
    ).toThrow(BadRequestException);

    registry.register(sampleManifest());
    expect(registry.listRegistered()).toHaveLength(1);
    expect(
      registry.getAuthorizedExtensions(['sample-ext'])['sample-ext']?.routes,
    ).toHaveLength(1);
    expect(registry.getAuthorizedExtensions([])).toEqual({});
  });

  it('enforces scoped permissions and encrypts/masks secrets in CoreBridge', () => {
    const db = {
      query: jest.fn().mockResolvedValue({ rows: [{ config: {} }] }),
    } as unknown as DatabaseService;
    const bridgeFactory = new PluginCoreBridgeService(db);

    const encrypted = bridgeFactory.encryptSecret('mi-secreto-smtp');
    expect(encrypted).not.toContain('mi-secreto-smtp');
    expect(bridgeFactory.decryptSecret(encrypted)).toBe('mi-secreto-smtp');

    const masked = bridgeFactory.maskConfigForClient(
      { mode: 'prod', apiKey: encrypted },
      sampleManifest().configSchema,
    );
    expect(masked).toEqual({ mode: 'prod', apiKey: '••••••••' });

    const bridge = bridgeFactory.createBridge({
      companyId: 'comp-1',
      actorId: 'user-1',
      pluginKey: 'sample-ext',
      declaredPermissions: ['reports.read'],
      grantedPermissions: ['reports.read'],
    });
    expect(bridge.hasPermission('reports.read')).toBe(true);
    expect(bridge.hasPermission('sales.write')).toBe(false);
    expect(() => bridge.assertPermission('sales.write')).toThrow(
      ForbiddenException,
    );
  });

  it('blocks installing without permission approval and blocks uninstalling active dependents', async () => {
    const mockDb = {
      query: jest.fn((sql: string) => {
        if (sql.includes('FROM erp_plugins'))
          return Promise.resolve({ rows: [] });
        if (sql.includes('FROM plugin_dependencies')) {
          return Promise.resolve({ rows: [] });
        }
        if (sql.includes('FROM plugin_required_permissions')) {
          return Promise.resolve({ rows: [] });
        }
        if (sql.includes('FROM company_plugins')) {
          return Promise.resolve({
            rows: [
              {
                id: 'cp-1',
                plugin_key: 'base-plugin',
                installed_version: '1.0.0',
                status: 'active',
                config: {},
                granted_permissions: [],
                manifest_snapshot: sampleManifest({
                  key: 'base-plugin',
                  name: 'Base Plugin',
                  requiredPermissions: [],
                }),
              },
              {
                id: 'cp-2',
                plugin_key: 'child-plugin',
                installed_version: '1.0.0',
                status: 'active',
                config: {},
                granted_permissions: ['reports.read'],
                manifest_snapshot: sampleManifest({
                  key: 'child-plugin',
                  name: 'Child Plugin',
                  dependencies: [
                    { pluginKey: 'base-plugin', minVersion: '1.0.0' },
                  ],
                }),
              },
            ],
          });
        }
        return Promise.resolve({ rows: [] });
      }),
      getPool: jest.fn(),
    } as unknown as DatabaseService;

    const registry = new PluginRegistryService(mockDb);
    registry.register(
      sampleManifest({ key: 'new-plugin', name: 'New Plugin' }),
    );
    const bridgeFactory = new PluginCoreBridgeService(mockDb);
    const scanner = new PluginSecurityScannerService(mockDb);
    const service = new PluginsService(
      mockDb,
      registry,
      bridgeFactory,
      scanner,
    );

    await expect(
      service.install('comp-1', 'user-1', 'new-plugin', []),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uninstall('comp-1', 'user-1', 'base-plugin', false),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uninstall('comp-1', 'user-1', 'base-plugin', true),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.deactivate('comp-1', 'user-1', 'base-plugin'),
    ).rejects.toThrow(ConflictException);
  });

  it('scans uploaded packages for threats, binaries, compatibility, and permission scope', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [{ permission_key: 'reports.read' }],
      }),
    } as unknown as DatabaseService;
    const scanner = new PluginSecurityScannerService(db);

    const cleanRes = await scanner.scanPackage({
      fileName: 'sample-ext.json',
      contentText: JSON.stringify(sampleManifest()),
    });
    expect(cleanRes.status).toBe('accepted');
    expect(cleanRes.sha256).toHaveLength(64);
    expect(cleanRes.findings).toEqual([]);
    expect(cleanRes.checks.every((c) => c.status === 'passed')).toBe(true);

    const incompatibleRes = await scanner.scanPackage({
      fileName: 'old-ext.json',
      contentText: JSON.stringify(
        sampleManifest({
          erpCompatibility: '>=9.0.0',
          requiredPermissions: [{ permissionKey: 'fake.perm', reason: 'N/A' }],
        }),
      ),
    });
    expect(incompatibleRes.status).toBe('rejected');
    expect(
      incompatibleRes.findings.some((f) => f.code === 'ERP_INCOMPATIBLE'),
    ).toBe(true);
    expect(
      incompatibleRes.findings.some((f) => f.code === 'UNKNOWN_PERMISSION'),
    ).toBe(true);

    const maliciousRes = await scanner.scanPackage({
      fileName: 'evil.json',
      contentText: JSON.stringify({
        ...sampleManifest(),
        description: '<script>eval("process.env")</script> DROP TABLE users',
      }),
    });
    expect(maliciousRes.status).toBe('quarantined');
    expect(maliciousRes.manifest).toBeNull();
    expect(
      maliciousRes.findings.some((f) => f.category === 'malware_risk'),
    ).toBe(true);

    const binaryExeRes = await scanner.scanPackage({
      fileName: 'payload.json',
      contentBase64: Buffer.from([0x4d, 0x5a, 0x90, 0x00]).toString('base64'),
    });
    expect(binaryExeRes.status).toBe('quarantined');
    expect(
      binaryExeRes.findings.some((f) => f.category === 'binary_blocked'),
    ).toBe(true);
  });
  it('aísla por empresa los paquetes subidos (D74)', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('FOR UPDATE')) {
          return { rows: [{ version: '1.0.0', source_type: 'uploaded_package', owner_company_id: 'comp-B' }] };
        }
        if (sql.includes('INSERT INTO plugin_submissions')) return { rows: [{ id: 'sub-1' }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM plugin_submissions')) return { rows: [{ id: 'sub-1', status: 'rejected' }] };
        return { rows: [] };
      }),
      getPool: () => ({ connect: async () => client }),
    } as unknown as DatabaseService;
    const scanner = {
      scanPackage: jest.fn(async () => ({
        status: 'accepted', summary: 'ok', findings: [], checks: [], manifest: sampleManifest({ version: '2.0.0' }),
        fileName: 'sample-ext.json', fileSize: 10, sha256: 'a'.repeat(64), pluginKey: 'sample-ext',
        pluginName: 'Extensión de prueba', pluginVersion: '2.0.0',
      })),
    } as unknown as PluginSecurityScannerService;
    const registry = new PluginRegistryService(db);
    const service = new PluginsService(db, registry, new PluginCoreBridgeService(db), scanner);

    // La empresa A no puede reemplazar el paquete de la empresa B que usa el mismo identificador.
    await service.submitPackage('comp-A', 'user-1', { file_name: 'sample-ext.json', content_text: '{}' });
    expect(queries.some((q) => q.sql.includes('INSERT INTO erp_plugins'))).toBe(false);
    const saved = queries.find((q) => q.sql.includes('INSERT INTO plugin_submissions'));
    expect(saved?.params?.[7]).toBe('rejected');

    // El catálogo se consulta con el filtro de la empresa.
    queries.length = 0;
    await service.overview('comp-A');
    const catalogQuery = queries.find((q) => q.sql.includes('FROM erp_plugins') && q.sql.includes('ORDER BY name'));
    expect(catalogQuery?.sql).toContain('owner_company_id = $1');
    expect(catalogQuery?.params).toEqual(['comp-A']);
  });
});
