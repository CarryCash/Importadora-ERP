import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { join, resolve } from 'path';
import { Client } from 'pg';
import { DatabaseService } from '../database/database.service';
import {
  BackupConfig,
  BackupState,
  DEFAULT_CONFIG,
  FILE_RE,
  RestoreTest,
  backupAlerts,
  fileNameFor,
  isDue,
  normalizeConfig,
  restoreTestDue,
  toPrune,
} from './backup-schedule';

/** Tablas que la prueba de restauración cuenta para comprobar que hay datos. */
const COUNTED_TABLES = ['companies', 'users', 'customers', 'products', 'sales', 'repair_orders', 'repair_photos'];

/**
 * Copias de seguridad y nube (D86).
 *
 * Copia completa de la base con pg_dump en la carpeta BACKUP_DIR. En Docker esa carpeta es una
 * carpeta de Windows (por defecto dentro de OneDrive, o una que Google Drive sincroniza): la app de
 * la nube la sube sola. El ERP no guarda claves de la nube. La configuración vive en la misma carpeta
 * (copias.json), así una restauración no la cambia.
 *
 * D88: cada copia se verifica al terminar (huella SHA-256 guardada aparte y lectura completa del archivo
 * con pg_restore --list) y, cada N días, se restaura de verdad en una base de prueba aparte que luego se
 * borra. Los resultados quedan en verificaciones.json y las fallas salen en las notificaciones.
 */
@Injectable()
export class BackupsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupsService.name);
  private timer?: NodeJS.Timeout;
  private running: Promise<unknown> | null = null;
  private lastError: { at: string; message: string } | null = null;

  readonly dir = resolve(process.env.BACKUP_DIR || join(process.cwd(), 'copias'));
  /** Cómo se ve la carpeta en Windows (solo para mostrarla). */
  readonly hostDir = process.env.BACKUP_HOST_DIR || this.dir;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    if (process.env.BACKUPS_DISABLED === 'true') return;
    // Revisa cada minuto si toca la copia diaria (y una vez al arrancar, tras dar tiempo a la base).
    setTimeout(() => void this.tick(), 60_000).unref();
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private configFile() {
    return join(this.dir, 'copias.json');
  }

  private stateFile() {
    return join(this.dir, 'verificaciones.json');
  }

  async getState(): Promise<BackupState> {
    try {
      const s = JSON.parse(await fs.readFile(this.stateFile(), 'utf8'));
      return { files: s?.files && typeof s.files === 'object' ? s.files : {}, last_failure: s?.last_failure ?? null, restore_test: s?.restore_test ?? null };
    } catch {
      return { files: {}, last_failure: null, restore_test: null };
    }
  }

  private async updateState(fn: (s: BackupState) => void) {
    const state = await this.getState();
    fn(state);
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.stateFile(), JSON.stringify(state, null, 2));
    return state;
  }

  /** Alertas para las notificaciones del ERP. */
  async alerts() {
    try {
      const [config, state, files] = await Promise.all([this.getConfig(), this.getState(), this.list()]);
      return backupAlerts(config, state, files, new Date());
    } catch {
      return [];
    }
  }

  async getConfig(): Promise<BackupConfig> {
    try {
      return normalizeConfig(JSON.parse(await fs.readFile(this.configFile(), 'utf8')));
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  async saveConfig(input: Partial<BackupConfig>) {
    const config = normalizeConfig({ ...(await this.getConfig()), ...input });
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.configFile(), JSON.stringify(config, null, 2));
    return config;
  }

  async list() {
    let names: string[] = [];
    try {
      names = (await fs.readdir(this.dir)).filter((n) => FILE_RE.test(n));
    } catch {
      /* la carpeta aún no existe */
    }
    const files = await Promise.all(
      names.map(async (name) => {
        const stat = await fs.stat(join(this.dir, name));
        const kind = FILE_RE.exec(name)?.[3] ?? 'manual';
        return { name, size: stat.size, created_at: stat.mtime.toISOString(), kind };
      }),
    );
    return files.sort((a, b) => b.name.localeCompare(a.name));
  }

  async status() {
    const [config, files, writable, tools, state] = await Promise.all([this.getConfig(), this.list(), this.writable(), this.toolsAvailable(), this.getState()]);
    return {
      folder: this.hostDir,
      writable,
      tools,
      running: this.running !== null,
      config,
      last_error: this.lastError ?? (state.last_failure && !state.last_failure.ok ? { at: state.last_failure.at, message: state.last_failure.message ?? '' } : null),
      files: files.map((f) => ({ ...f, check: state.files[f.name] ?? null })),
      restore_test: state.restore_test ?? null,
      alerts: backupAlerts(config, state, files, new Date()),
    };
  }

  private async writable() {
    try {
      await fs.mkdir(this.dir, { recursive: true });
      const probe = join(this.dir, '.prueba-escritura');
      await fs.writeFile(probe, 'ok');
      await fs.unlink(probe);
      return true;
    } catch {
      return false;
    }
  }

  private toolsAvailable() {
    return new Promise<boolean>((done) => {
      const child = spawn(this.tool('pg_dump'), ['--version']);
      child.on('error', () => done(false));
      child.on('close', (code) => done(code === 0));
    });
  }

  private tool(name: 'pg_dump' | 'pg_restore') {
    const dir = process.env.PG_BIN_DIR;
    return dir ? join(dir, name) : name;
  }

  private dbEnv() {
    return {
      ...process.env,
      PGHOST: process.env.DATABASE_HOST || 'localhost',
      PGPORT: String(process.env.DATABASE_PORT || 5432),
      PGUSER: process.env.DATABASE_USER || 'postgres',
      PGPASSWORD: process.env.DATABASE_PASSWORD || '',
      PGDATABASE: process.env.DATABASE_NAME || 'importadora',
    };
  }

  private exec(cmd: string, args: string[], onStdout?: (chunk: string) => void) {
    return new Promise<void>((done, fail) => {
      const child = spawn(cmd, args, { env: this.dbEnv() });
      let stderr = '';
      if (onStdout) child.stdout.on('data', (d) => onStdout(d.toString()));
      else child.stdout.resume();
      child.stderr.on('data', (d) => (stderr = (stderr + d.toString()).slice(-4000)));
      child.on('error', (e) => fail(new Error(e.message.includes('ENOENT') ? `No se encontró ${cmd}. En Docker viene incluido; fuera de Docker instala las herramientas de PostgreSQL 16.` : e.message)));
      child.on('close', (code) => (code === 0 ? done() : fail(new Error(stderr.trim() || `${cmd} terminó con el código ${code}`))));
    });
  }

  /** Hace una copia. Solo una a la vez. */
  async create(reason: 'manual' | 'auto' | 'antes-de-restaurar' = 'manual') {
    if (this.running) throw new BadRequestException('Ya hay una copia o restauración en curso. Espera a que termine.');
    const job = this.dump(reason);
    this.running = job;
    try {
      return await job;
    } finally {
      this.running = null;
    }
  }

  private async dump(reason: string) {
    await fs.mkdir(this.dir, { recursive: true });
    const name = fileNameFor(new Date(), reason === 'manual' ? undefined : reason);
    const final = join(this.dir, name);
    // Se escribe con otro nombre y se renombra al final: la nube nunca sube una copia a medias.
    const temp = `${final}.parcial`;
    try {
      await this.exec(this.tool('pg_dump'), ['--format=custom', '--no-owner', '--no-privileges', `--file=${temp}`]);
      await fs.rename(temp, final);
    } catch (error) {
      await fs.unlink(temp).catch(() => undefined);
      this.lastError = { at: new Date().toISOString(), message: (error as Error).message };
      await this.updateState((s) => (s.last_failure = { ok: false, at: this.lastError!.at, message: this.lastError!.message })).catch(() => undefined);
      throw new BadRequestException(`No se pudo hacer la copia: ${(error as Error).message}`);
    }
    this.lastError = null;
    // Verificación inmediata: huella del archivo y lectura completa del contenido.
    const check = await this.check(name);
    await this.updateState((s) => {
      s.files[name] = check;
      s.last_failure = check.ok ? null : { ok: false, at: check.at, message: `La copia ${name} no pasó la verificación: ${check.message}` };
    });
    const config = await this.getConfig();
    for (const old of toPrune((await this.list()).map((f) => f.name), config.keep)) await this.deleteFile(old);
    const stat = await fs.stat(final);
    this.logger.log(`Copia de seguridad creada: ${name} (${check.ok ? 'verificada' : 'NO pasó la verificación'})`);
    return { name, size: stat.size, verified: check.ok, sha256: check.sha256 };
  }

  private async sha256(path: string) {
    const hash = createHash('sha256');
    await new Promise<void>((done, fail) => createReadStream(path).on('data', (c) => hash.update(c)).on('end', () => done()).on('error', fail));
    return hash.digest('hex');
  }

  /**
   * Comprueba una copia: la huella SHA-256 debe coincidir con la guardada al crearla (si se dañó en el
   * disco o en la nube, cambia) y pg_restore debe poder leer el índice completo del archivo.
   */
  private async check(name: string): Promise<{ ok: boolean; at: string; sha256?: string; message?: string }> {
    const path = this.safePath(name);
    const at = new Date().toISOString();
    try {
      const sha = await this.sha256(path);
      const sidecar = `${path}.sha256`;
      const saved = await fs.readFile(sidecar, 'utf8').then((t) => t.trim().split(/\s+/)[0]).catch(() => null);
      if (saved && saved !== sha) return { ok: false, at, sha256: sha, message: 'La huella SHA-256 no coincide con la de la copia original: el archivo cambió o se dañó.' };
      if (!saved) await fs.writeFile(sidecar, `${sha}  ${name}\n`);
      let entries = 0;
      await this.exec(this.tool('pg_restore'), ['--list', path], (chunk) => (entries += (chunk.match(/^\d+;/gm) ?? []).length));
      if (entries < 10) return { ok: false, at, sha256: sha, message: 'El archivo casi no tiene contenido.' };
      return { ok: true, at, sha256: sha, message: `${entries} elementos legibles.` };
    } catch (error) {
      return { ok: false, at, message: (error as Error).message };
    }
  }

  /** Verifica una copia a pedido (botón «Verificar»). */
  async verify(name: string) {
    await fs.access(this.safePath(name)).catch(() => {
      throw new NotFoundException('No existe esa copia.');
    });
    const result = await this.check(name);
    await this.updateState((s) => (s.files[name] = result));
    return result;
  }

  /**
   * Prueba de restauración real: restaura la copia en una base aparte (…_prueba_restauracion), cuenta
   * tablas y filas, y la borra. La base de trabajo no se toca.
   */
  async restoreTest(name?: string): Promise<RestoreTest> {
    if (this.running) throw new BadRequestException('Ya hay una copia o restauración en curso. Espera a que termine.');
    const file = name ?? (await this.list())[0]?.name;
    if (!file) throw new BadRequestException('Aún no hay copias para probar.');
    const path = this.safePath(file);
    await fs.access(path).catch(() => {
      throw new NotFoundException('No existe esa copia.');
    });
    const job = this.runRestoreTest(file, path);
    this.running = job;
    try {
      return await job;
    } finally {
      this.running = null;
    }
  }

  private async runRestoreTest(file: string, path: string): Promise<RestoreTest> {
    const scratch = `${this.dbEnv().PGDATABASE}_prueba_restauracion`.slice(0, 63);
    const quoted = `"${scratch.replace(/"/g, '')}"`;
    const at = new Date().toISOString();
    let result: RestoreTest;
    try {
      const check = await this.check(file);
      if (!check.ok) throw new Error(check.message ?? 'La copia no pasó la verificación.');
      await this.db.query(`DROP DATABASE IF EXISTS ${quoted}`);
      await this.db.query(`CREATE DATABASE ${quoted}`);
      try {
        await this.exec(this.tool('pg_restore'), ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${scratch}`, path]);
        const env = this.dbEnv();
        const client = new Client({ host: env.PGHOST, port: Number(env.PGPORT), user: env.PGUSER, password: env.PGPASSWORD, database: scratch });
        await client.connect();
        try {
          const tables = (await client.query(`SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`)).rows[0].n;
          const rows: Record<string, number> = {};
          for (const t of COUNTED_TABLES) {
            const exists = (await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${t}`])).rows[0].ok;
            if (exists) rows[t] = (await client.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n;
          }
          if (!rows.companies) throw new Error('La copia se restauró pero no tiene empresas: no sirve para recuperar el ERP.');
          result = { ok: true, at, file, tables, rows, message: `Restaurada en una base de prueba: ${tables} tablas.` };
        } finally {
          await client.end().catch(() => undefined);
        }
      } finally {
        await this.db.query(`DROP DATABASE IF EXISTS ${quoted}`).catch(() => undefined);
      }
    } catch (error) {
      const msg = (error as Error).message;
      result = {
        ok: false,
        at,
        file,
        message: /permission denied to create database|permiso denegado para crear/i.test(msg) ? 'El usuario de la base no puede crear la base de prueba (necesita permiso CREATEDB).' : msg,
      };
    }
    await this.updateState((s) => (s.restore_test = result));
    if (result.ok) this.logger.log(`Prueba de restauración correcta: ${file}`);
    else this.logger.error(`Prueba de restauración fallida (${file}): ${result.message}`);
    return result;
  }

  private async deleteFile(name: string) {
    await fs.unlink(join(this.dir, name)).catch(() => undefined);
    await fs.unlink(join(this.dir, `${name}.sha256`)).catch(() => undefined);
    await this.updateState((s) => delete s.files[name]).catch(() => undefined);
  }

  private safePath(name: string) {
    if (!FILE_RE.test(name)) throw new BadRequestException('Nombre de copia no válido.');
    return join(this.dir, name);
  }

  async openForDownload(name: string) {
    const path = this.safePath(name);
    try {
      await fs.access(path);
    } catch {
      throw new NotFoundException('No existe esa copia.');
    }
    return createReadStream(path);
  }

  /**
   * Restaura una copia sobre la base actual. Antes guarda una copia de seguridad del estado actual y
   * después aplica las migraciones que falten (por si la copia es de una versión anterior del ERP).
   */
  async restore(name: string, confirmation: unknown) {
    if (confirmation !== 'RESTAURAR') throw new BadRequestException('Escribe RESTAURAR para confirmar.');
    const path = this.safePath(name);
    await fs.access(path).catch(() => {
      throw new NotFoundException('No existe esa copia.');
    });
    const safety = await this.create('antes-de-restaurar');
    if (this.running) throw new BadRequestException('Ya hay una copia o restauración en curso.');
    const job = (async () => {
      await this.exec(this.tool('pg_restore'), ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--single-transaction', `--dbname=${this.dbEnv().PGDATABASE}`, path]);
      await this.exec(process.execPath, [join(process.cwd(), 'scripts', 'init-db.js')]);
    })();
    this.running = job;
    try {
      await job;
    } catch (error) {
      throw new BadRequestException(`No se pudo restaurar: ${(error as Error).message}. La base quedó como estaba; también tienes la copia ${safety.name}.`);
    } finally {
      this.running = null;
    }
    this.logger.warn(`Base restaurada desde ${name} (copia previa: ${safety.name})`);
    return { restored: name, safety_copy: safety.name };
  }

  async remove(name: string) {
    await fs.access(this.safePath(name)).catch(() => {
      throw new NotFoundException('No existe esa copia.');
    });
    await this.deleteFile(name);
    return { deleted: name };
  }

  private async tick() {
    if (this.running) return;
    try {
      const config = await this.getConfig();
      const autos = (await this.list()).filter((f) => f.kind === 'auto');
      const last = autos[0] ? new Date(autos[0].created_at) : null;
      if (isDue(config, new Date(), last)) await this.create('auto');
      else if (!this.running && restoreTestDue(config, (await this.getState()).restore_test, new Date()) && (await this.list()).length) await this.restoreTest();
    } catch (error) {
      this.logger.error(`Copia automática fallida: ${(error as Error).message}`);
    }
  }
}
