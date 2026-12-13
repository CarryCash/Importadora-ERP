import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { FeatureMap, featureLabel, featuresForPath, readFeatures } from './business-features';

/**
 * Funciones apagadas por empresa (D82): sus rutas del API responden 403, no solo se ocultan del menú.
 * Lee la configuración con una caché corta; guardar en Configuración → Funciones la limpia al instante.
 */
@Injectable()
export class FeaturesGuard implements CanActivate {
  private static cache = new Map<string, { at: number; map: FeatureMap }>();

  static invalidate(companyId: string) {
    FeaturesGuard.cache.delete(companyId);
  }

  constructor(private readonly db: DatabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<{ method: string; originalUrl?: string; url: string; user?: { company_id?: string } }>();
    const needed = featuresForPath(req.method, req.originalUrl ?? req.url);
    const companyId = req.user?.company_id;
    if (!needed.length || !companyId) return true;
    const map = await this.features(companyId);
    const off = needed.find((f) => !map[f]);
    if (off) {
      throw new ForbiddenException(`La función «${featureLabel(off)}» está apagada para tu empresa. El administrador puede encenderla en Configuración → Funciones.`);
    }
    return true;
  }

  private async features(companyId: string) {
    const hit = FeaturesGuard.cache.get(companyId);
    if (hit && Date.now() - hit.at < 30_000) return hit.map;
    const settings = (await this.db.query('SELECT settings FROM company_settings WHERE company_id = $1', [companyId])).rows[0]?.settings ?? null;
    const map = readFeatures(settings);
    FeaturesGuard.cache.set(companyId, { at: Date.now(), map });
    return map;
  }
}
