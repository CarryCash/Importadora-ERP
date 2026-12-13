import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CompanyRepository } from './company.repository';
import { DatabaseService } from '../database/database.service';
import { BUSINESS_TYPES, BusinessType, dependencyProblem, FEATURE_KEYS, FEATURES, FeatureMap, featuresToSettings, readFeatures } from './business-features';
import { FeaturesGuard } from './features.guard';

/**
 * Módulos que la empresa puede mostrar u ocultar en el menú (D43). Se aceptan también los que
 * siempre se ven o ya se retiraron, para no rechazar listas guardadas antes.
 */
const allowedModules = new Set([
  'dashboard', 'customers', 'products', 'inventory', 'logistics', 'suppliers', 'imports', 'finance',
  'treasury', 'accounting', 'hr', 'purchasing', 'sri', 'users', 'sales',
]);

@Injectable()
export class CompanyService {
  constructor(private readonly repository: CompanyRepository, private readonly db: DatabaseService) {}

  async getSettings(companyId: string) {
    const row = await this.repository.getSettings(companyId);
    if (!row) throw new NotFoundException('No se encontró la empresa activa.');
    const { rawSettings, ...settings } = row;
    const features = readFeatures(rawSettings);
    return {
      ...settings,
      creditSales: features.creditSales,
      features,
      businessType: (rawSettings?.businessType as BusinessType | undefined) ?? null,
      setupCompletedAt: (rawSettings?.setupCompletedAt as string | undefined) ?? null,
    };
  }

  /** Configuración → Funciones (D82): tipo de negocio, funciones con su explicación y dependencias. */
  async getFeatures(companyId: string) {
    const s = await this.getSettings(companyId);
    return { businessType: s.businessType, setupCompletedAt: s.setupCompletedAt, features: s.features, catalog: FEATURES, types: BUSINESS_TYPES };
  }

  /**
   * Guarda el tipo de negocio y las funciones. Apagar no borra datos: solo bloquea las pantallas y el API
   * de esa función hasta que se vuelva a encender. `completeSetup` marca terminado el asistente inicial.
   */
  async saveFeatures(companyId: string, actorId: string, input: Record<string, unknown>) {
    const type = input.businessType;
    if (!BUSINESS_TYPES.some((t) => t.key === type)) throw new BadRequestException('Elige el tipo de negocio.');
    const raw = input.features as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== 'object') throw new BadRequestException('Indica qué funciones usa la empresa.');
    const unknown = Object.keys(raw).find((k) => !FEATURE_KEYS.includes(k as never));
    if (unknown) throw new BadRequestException(`La función «${unknown}» no existe.`);
    const before = await this.getSettings(companyId);
    const map = { ...before.features } as FeatureMap;
    for (const key of FEATURE_KEYS) if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') throw new BadRequestException('Cada función va encendida o apagada.');
      map[key] = raw[key];
    }
    const problem = dependencyProblem(map);
    if (problem) throw new BadRequestException(problem);
    const current = (await this.db.query('SELECT settings FROM company_settings WHERE company_id = $1', [companyId])).rows[0]?.settings ?? {};
    const patch: Record<string, unknown> = { ...featuresToSettings(map, current.enabledModules), businessType: type };
    if (input.completeSetup === true) patch.setupCompletedAt = before.setupCompletedAt ?? new Date().toISOString();
    await this.repository.updateSettings(companyId, actorId, patch);
    FeaturesGuard.invalidate(companyId);
    const changed = FEATURE_KEYS.filter((k) => before.features[k] !== map[k]);
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'company.features', 'company_settings', $4, 200, $3::jsonb)`,
      [companyId, actorId || null, JSON.stringify({
        before: { businessType: before.businessType, features: before.features },
        after: { businessType: type, features: map },
        changed,
        setup: input.completeSetup === true,
      }), String(companyId)],
    );
    return this.getFeatures(companyId);
  }

  /**
   * Apariencia y módulos visibles. El nombre que se muestra es el nombre comercial de Empresa (D43):
   * aquí ya no se edita (antes «Restablecer» lo cambiaba a «Importadora ERP»).
   */
  async updateSettings(companyId: string, actorId: string, input: Record<string, unknown>) {
    const brandColor = typeof input.brandColor === 'string' ? input.brandColor : '#064035';
    if (!/^#[0-9a-fA-F]{6}$/.test(brandColor)) {
      throw new BadRequestException('El color de marca debe ser un color hexadecimal válido.');
    }

    const actionColor = typeof input.actionColor === 'string' ? input.actionColor : '#17365D';
    if (!/^#[0-9a-fA-F]{6}$/.test(actionColor)) {
      throw new BadRequestException('El color de los botones debe ser un color hexadecimal válido.');
    }

    const logoDataUrl = typeof input.logoDataUrl === 'string' ? input.logoDataUrl : '';
    const validLogo = logoDataUrl === '' || /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(logoDataUrl);
    if (!validLogo || logoDataUrl.length > 1_450_000) {
      throw new BadRequestException('El logotipo debe ser una imagen PNG, JPG, WEBP o SVG menor a 1 MB.');
    }

    // Módulos y venta a crédito ya no se guardan aquí: van por Configuración → Funciones (D82),
    // que revisa dependencias y bloquea el API. Una lista antigua se valida pero se ignora.
    const requestedModules = Array.isArray(input.enabledModules) ? input.enabledModules : [];
    if (requestedModules.some((module) => typeof module !== 'string' || !allowedModules.has(module))) {
      throw new BadRequestException('La lista contiene un módulo no permitido.');
    }

    const updated = await this.repository.updateSettings(companyId, actorId, { logoDataUrl, brandColor, actionColor });
    if (!updated) throw new NotFoundException('No se encontró la empresa activa.');
    return this.getSettings(companyId);
  }

  async getRolePermissions(companyId: string) {
    return this.repository.getRolePermissions(companyId);
  }

  async getRoles(companyId: string) {
    return this.repository.getRoles(companyId);
  }

  async roleExists(companyId: string, roleKey: string) {
    return this.repository.roleExists(companyId, roleKey);
  }

  async createRole(companyId: string, input: { role_key?: unknown; display_name?: unknown; description?: unknown }) {
    const roleKey = typeof input.role_key === 'string' ? input.role_key.trim().toLowerCase() : '';
    const displayName = typeof input.display_name === 'string' ? input.display_name.trim() : '';
    const description = typeof input.description === 'string' ? input.description.trim() : '';
    if (!/^[a-z][a-z0-9_]{1,29}$/.test(roleKey)) throw new BadRequestException('El código debe tener 2–30 caracteres: minúsculas, números o guion bajo.');
    if (!displayName || displayName.length > 80 || description.length > 240) throw new BadRequestException('Indica un nombre de hasta 80 caracteres y una descripción de hasta 240.');
    if (['admin', 'sales', 'warehouse', 'user'].includes(roleKey)) throw new ConflictException('Ese código está reservado por un rol del sistema.');
    try {
      return await this.repository.createRole(companyId, roleKey, displayName, description);
    } catch (error) {
      if ((error as { code?: string })?.code === '23505') throw new ConflictException('Ya existe un rol con ese código.');
      throw error;
    }
  }

  async deleteRole(companyId: string, roleKey: string) {
    if (!/^[a-z][a-z0-9_]{1,29}$/.test(roleKey)) throw new BadRequestException('Código de rol no válido.');
    if (['admin', 'sales', 'warehouse', 'user'].includes(roleKey)) throw new BadRequestException('Los roles del sistema no se pueden eliminar.');
    if (await this.repository.hasRoleMembers(companyId, roleKey)) throw new ConflictException('Reasigna primero a los usuarios que tienen este rol.');
    if (!await this.repository.deleteRole(companyId, roleKey)) throw new NotFoundException('No se encontró el rol o no se puede eliminar.');
    return { success: true };
  }

  async updateRolePermissions(companyId: string, role: string, input: unknown) {
    if (!/^[a-z][a-z0-9_]{1,29}$/.test(role) || ['admin'].includes(role)) throw new BadRequestException('Ese rol no se puede modificar desde esta pantalla.');
    if (!Array.isArray(input) || input.some((permission) => typeof permission !== 'string')) {
      throw new BadRequestException('Envía una lista válida de permisos.');
    }
    const allowed = new Set(await this.repository.getPermissionKeys());
    const permissionKeys = [...new Set(input as string[])];
    if (permissionKeys.some((permission) => !allowed.has(permission))) {
      throw new BadRequestException('La lista incluye un permiso desconocido.');
    }
    const fixedAdminPermissions = new Set(['settings.manage', 'users.manage', 'users.read', 'finance.read', 'finance.write']);
    if (role!=='erp_admin'&&permissionKeys.some((permission) => fixedAdminPermissions.has(permission))) {
      throw new BadRequestException('La administración de usuarios, configuración y finanzas está reservada al administrador.');
    }
    return this.repository.updateRolePermissions(companyId, role, permissionKeys);
  }
}
