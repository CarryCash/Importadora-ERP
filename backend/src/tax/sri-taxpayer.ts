import { BadRequestException, Controller, Get, Global, HttpException, Injectable, Module, Param, Req, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { checkCedula, checkIdentification, checkRuc } from './identification';

/*
 * Consulta del RUC en el catastro público del SRI (D65).
 *
 * Usa el mismo servicio que la página «Consulta de RUC» de srienlinea.sri.gob.ec. No es una API
 * documentada por el SRI: puede cambiar sin aviso, así que la consulta es una ayuda y nunca
 * bloquea una venta. Se llama desde el servidor (el navegador no puede por CORS), con tiempo
 * límite corto, y el resultado se guarda para no repetirla: 7 días si existe, 1 día si no.
 * Solo se guardan los datos que usa el ERP (no el representante legal).
 */

const BASE = 'https://srienlinea.sri.gob.ec/sri-catastro-sujeto-servicio-internet/rest';
const TIMEOUT_MS = 8000;
const FRESH_FOUND_MS = 7 * 24 * 3600 * 1000;
const FRESH_MISSING_MS = 24 * 3600 * 1000;
const RATE_LIMIT_PER_MINUTE = 30;

export type SriEstablishment = { number: string; trade_name: string | null; address: string; open: boolean; main: boolean };

export type SriTaxpayer = {
  ruc: string;
  found: boolean;
  legal_name: string | null;
  trade_name: string | null;
  status: string | null;
  active: boolean;
  taxpayer_type: string | null;
  party_type: 'natural' | 'legal' | null;
  sri_regime: 'GENERAL' | 'RIMPE_EMPRENDEDOR' | 'RIMPE_NEGOCIO_POPULAR' | null;
  regime_label: string | null;
  accounting_required: boolean | null;
  withholding_agent: boolean | null;
  special_taxpayer: boolean | null;
  ghost: boolean;
  nonexistent_transactions: boolean;
  activity: string | null;
  start_date: string | null;
  address: string | null;
  establishments: SriEstablishment[];
  establishments_total: number;
  warnings: string[];
};

export type SriLookupResult = SriTaxpayer & { fetched_at: string; source: 'sri' | 'cache' | 'stale' };

const yes = (value: unknown) => (value == null ? null : String(value).trim().toUpperCase() === 'SI');
const text = (value: unknown) => {
  const v = value == null ? '' : String(value).trim();
  return v ? v : null;
};

function mapRegime(regime: string | null, category: string | null): SriTaxpayer['sri_regime'] {
  const r = (regime ?? '').toUpperCase();
  const c = (category ?? '').toUpperCase();
  if (r.includes('RIMPE')) return c.includes('POPULAR') ? 'RIMPE_NEGOCIO_POPULAR' : 'RIMPE_EMPRENDEDOR';
  if (r.includes('GENERAL')) return 'GENERAL';
  return null;
}

function normalize(ruc: string, raw: any, establishments: any[]): SriTaxpayer {
  if (!raw) {
    return {
      ruc, found: false, legal_name: null, trade_name: null, status: null, active: false, taxpayer_type: null, party_type: null,
      sri_regime: null, regime_label: null, accounting_required: null, withholding_agent: null, special_taxpayer: null,
      ghost: false, nonexistent_transactions: false, activity: null, start_date: null, address: null, establishments: [], establishments_total: 0,
      warnings: ['El SRI no tiene registrado este RUC.'],
    };
  }
  const status = text(raw.estadoContribuyenteRuc);
  const type = text(raw.tipoContribuyente);
  const regime = text(raw.regimen);
  const category = text(raw.categoria);
  const list: SriEstablishment[] = (Array.isArray(establishments) ? establishments : []).map((e: any) => ({
    number: String(e?.numeroEstablecimiento ?? '').padStart(3, '0'),
    trade_name: text(e?.nombreFantasiaComercial),
    address: text(e?.direccionCompleta) ?? '',
    open: String(e?.estado ?? '').toUpperCase() === 'ABIERTO',
    main: String(e?.matriz ?? '').toUpperCase() === 'SI',
  }));
  const main = list.find((e) => e.main && e.open) ?? list.find((e) => e.number === '001' && e.open) ?? list.find((e) => e.open) ?? null;
  const ghost = yes(raw.contribuyenteFantasma) === true;
  const nonexistent = yes(raw.transaccionesInexistente) === true;
  const active = (status ?? '').toUpperCase() === 'ACTIVO';
  const warnings: string[] = [];
  if (!active) warnings.push(`El RUC está ${status ? status.toLowerCase() : 'sin estado'} en el SRI.`);
  if (ghost) warnings.push('El SRI lo marca como contribuyente fantasma.');
  if (nonexistent) warnings.push('El SRI lo marca con transacciones inexistentes.');
  return {
    ruc,
    found: true,
    legal_name: text(raw.razonSocial),
    trade_name: main?.trade_name ?? null,
    status,
    active,
    taxpayer_type: type,
    party_type: type ? ((type.toUpperCase().includes('NATURAL')) ? 'natural' : 'legal') : null,
    sri_regime: mapRegime(regime, category),
    regime_label: [regime, category].filter(Boolean).join(' · ') || null,
    accounting_required: yes(raw.obligadoLlevarContabilidad),
    withholding_agent: yes(raw.agenteRetencion),
    special_taxpayer: yes(raw.contribuyenteEspecial),
    ghost,
    nonexistent_transactions: nonexistent,
    activity: text(raw.actividadEconomicaPrincipal),
    start_date: text(raw.informacionFechasContribuyente?.fechaInicioActividades)?.slice(0, 10) ?? null,
    address: main?.address ?? null,
    // Algunas cadenas tienen cientos: se guardan los abiertos primero, hasta 50.
    establishments: [...list].sort((a, b) => Number(b.open) - Number(a.open) || a.number.localeCompare(b.number)).slice(0, 50),
    establishments_total: list.length,
    warnings,
  };
}

@Injectable()
export class SriTaxpayerService {
  constructor(private readonly db: DatabaseService) {}

  /** Cédula (10) o RUC (13) → RUC a consultar. Una cédula solo aparece si la persona tiene RUC. */
  toRuc(number: string) {
    const value = String(number ?? '').replace(/\D/g, '');
    if (value.length === 10) {
      if (!checkCedula(value)) throw new BadRequestException('La cédula no es válida: revisa los 10 dígitos.');
      return value + '001';
    }
    if (value.length === 13) {
      if (checkRuc(value) === 'invalid') throw new BadRequestException('El RUC no es válido: son 13 dígitos que terminan en 001.');
      return value;
    }
    throw new BadRequestException('Escribe una cédula (10 dígitos) o un RUC (13 dígitos).');
  }

  async lookup(companyId: string, userId: string | null, number: string): Promise<SriLookupResult> {
    const ruc = this.toRuc(number);
    await this.rateLimit(userId);
    const cached = (await this.db.query(
      `SELECT found, data, fetched_at FROM sri_taxpayer_lookups WHERE ruc = $1`, [ruc],
    )).rows[0];
    const age = cached ? Date.now() - new Date(cached.fetched_at).getTime() : Infinity;
    if (cached && age < (cached.found ? FRESH_FOUND_MS : FRESH_MISSING_MS)) {
      await this.log(companyId, userId, ruc, 'cache');
      return { ...(cached.data as SriTaxpayer), fetched_at: new Date(cached.fetched_at).toISOString(), source: 'cache' };
    }
    let data: SriTaxpayer;
    try {
      data = await this.fetchFromSri(ruc);
    } catch {
      await this.log(companyId, userId, ruc, cached ? 'stale' : 'error');
      if (cached) {
        return {
          ...(cached.data as SriTaxpayer),
          warnings: [...((cached.data as SriTaxpayer).warnings ?? []), 'El SRI no respondió: se muestran los datos de la última consulta.'],
          fetched_at: new Date(cached.fetched_at).toISOString(),
          source: 'stale',
        };
      }
      throw new ServiceUnavailableException('El SRI no responde en este momento. Escribe los datos a mano y continúa.');
    }
    const saved = (await this.db.query(
      `INSERT INTO sri_taxpayer_lookups (ruc, found, data, fetched_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (ruc) DO UPDATE SET found = EXCLUDED.found, data = EXCLUDED.data, fetched_at = now()
       RETURNING fetched_at`,
      [ruc, data.found, JSON.stringify(data)],
    )).rows[0];
    await this.log(companyId, userId, ruc, 'sri');
    return { ...data, fetched_at: new Date(saved.fetched_at).toISOString(), source: 'sri' };
  }

  /**
   * Valida una identificación antes de guardarla. Un RUC de sociedad o entidad pública que no
   * cuadra el dígito verificador se acepta solo si el SRI confirma que existe.
   */
  async assertIdentification(companyId: string, userId: string | null, type: string, number: string, message: string) {
    const result = checkIdentification(type, number);
    if (result === 'valid') return;
    if (result === 'check_digit') {
      let lookup: SriLookupResult | null = null;
      try {
        lookup = await this.lookup(companyId, userId, number);
      } catch (error) {
        if (error instanceof HttpException && error.getStatus() === 503) {
          throw new BadRequestException('Este RUC no cuadra el dígito verificador y el SRI no responde para confirmarlo. Inténtalo en unos minutos.');
        }
        throw error;
      }
      if (lookup.found) return;
    }
    throw new BadRequestException(message);
  }

  private async fetchFromSri(ruc: string): Promise<SriTaxpayer> {
    const get = async (path: string) => {
      const response = await fetch(`${BASE}/${path}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 204 || response.status === 404) return null;
      if (!response.ok) throw new Error(`SRI ${response.status}`);
      const body = await response.text();
      return body.trim() ? JSON.parse(body) : null;
    };
    const taxpayers = await get(`ConsolidadoContribuyente/obtenerPorNumerosRuc?&ruc=${ruc}`);
    const raw = Array.isArray(taxpayers) ? taxpayers[0] : taxpayers;
    if (!raw || !raw.numeroRuc) return normalize(ruc, null, []);
    let establishments: any[] = [];
    try {
      establishments = (await get(`Establecimiento/consultarPorNumeroRuc?numeroRuc=${ruc}`)) ?? [];
    } catch {
      establishments = []; // los establecimientos son un extra: sin ellos igual sirve la consulta
    }
    return normalize(ruc, raw, establishments);
  }

  private async rateLimit(userId: string | null) {
    if (!userId) return;
    const recent = await this.db.query(
      `SELECT count(*)::int n FROM sri_taxpayer_lookup_log WHERE user_id = $1 AND created_at > now() - interval '1 minute'`,
      [userId],
    );
    if (recent.rows[0].n >= RATE_LIMIT_PER_MINUTE) {
      throw new HttpException('Demasiadas consultas al SRI en un minuto. Espera un momento.', 429);
    }
  }

  private async log(companyId: string, userId: string | null, ruc: string, source: string) {
    await this.db.query(
      `INSERT INTO sri_taxpayer_lookup_log (company_id, user_id, ruc, source) VALUES ($1, $2, $3, $4)`,
      [companyId, userId, ruc, source],
    );
  }
}

/** Cualquier usuario con sesión (back-office o caja) puede consultar: son datos públicos del SRI. */
@Controller('api/sri')
export class SriTaxpayerController {
  constructor(private readonly service: SriTaxpayerService) {}

  @Get('taxpayers/:number')
  lookup(@Req() req: any, @Param('number') number: string) {
    return this.service.lookup(req.user.company_id, req.user.sub, number);
  }
}

@Global()
@Module({
  controllers: [SriTaxpayerController],
  providers: [SriTaxpayerService],
  exports: [SriTaxpayerService],
})
export class SriModule {}
