import { config } from 'dotenv';
import { resolve } from 'node:path';

/*
 * Se ejecuta antes de cargar cualquier módulo de la app: JwtModule lee
 * JWT_SECRET y DatabaseService lee DATABASE_* en el momento de importarse.
 *
 * Salvaguarda: las pruebas crean y borran datos. Solo pueden correr contra una
 * base cuyo nombre termine en "_test" (backend/.env.test → importadora_test,
 * con el rol erp_test que no tiene permisos sobre la base real).
 */
config({
  path: resolve(__dirname, '../../.env.test'),
  override: true,
  quiet: true,
});

// D86: las pruebas no hacen copias de seguridad automáticas.
process.env.BACKUPS_DISABLED = 'true';

const database = process.env.DATABASE_NAME ?? '';
if (!database.endsWith('_test')) {
  throw new Error(
    `Pruebas de integración bloqueadas: DATABASE_NAME="${database}" no termina en "_test". ` +
      'Nunca se ejecutan contra la base real.',
  );
}
