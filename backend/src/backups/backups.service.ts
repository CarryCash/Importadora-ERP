import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn } from 'child_process';
import { createReadStream, promises as fs } from 'fs';
import { join, resolve } from 'path';
import { BackupConfig, DEFAULT_CONFIG, FILE_RE, fileNameFor, isDue, normalizeConfig, toPrune } from './backup-schedule';

/**
 * Copias de seguridad y nube (D86).
 *
 * Copia completa de la base con pg_dump en la carpeta BACKUP_DIR. En Docker esa carpeta es una
 * carpeta de Windows (por defecto dentro de OneDrive, o una que Google Drive sincroniza): la app de
 * la nube la sube sola. El ERP no guarda claves de la nube. La configuración vive en la misma carpeta
 * (copias.json), así una restauración no la cambia.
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
    const [config, files, writable, tools] = await Promise.all([this.getConfig(), this.list(), this.writable(), this.toolsAvailable()]);
    return {
      folder: this.hostDir,
      writable,
      tools,
      running: this.running !== null,
      config,
      last_error: this.lastError,
      files,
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

  private exec(cmd: string, args: string[]) {
    return new Promise<void>((done, fail) => {
      const child = spawn(cmd, args, { env: this.dbEnv() });
      let stderr = '';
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
      throw new BadRequestException(`No se pudo hacer la copia: ${(error as Error).message}`);
    }
    this.lastError = null;
    const config = await this.getConfig();
    for (const old of toPrune((await this.list()).map((f) => f.name), config.keep)) await fs.unlink(join(this.dir, old)).catch(() => undefined);
    const stat = await fs.stat(final);
    this.logger.log(`Copia de seguridad creada: ${name}`);
    return { name, size: stat.size };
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
    await fs.unlink(this.safePath(name)).catch(() => {
      throw new NotFoundException('No existe esa copia.');
    });
    return { deleted: name };
  }

  private async tick() {
    if (this.running) return;
    try {
      const config = await this.getConfig();
      const autos = (await this.list()).filter((f) => f.kind === 'auto');
      const last = autos[0] ? new Date(autos[0].created_at) : null;
      if (isDue(config, new Date(), last)) await this.create('auto');
    } catch (error) {
      this.logger.error(`Copia automática fallida: ${(error as Error).message}`);
    }
  }
}
