// Copia de seguridad desde la consola (D86): node scripts/backup-now.js [motivo]
// La usa Actualizar-ERP.bat antes de actualizar. Mismo formato y carpeta que Configuración → Copias y nube.
require('dotenv').config();
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const reason = (process.argv[2] || 'manual').replace(/[^a-z-]/g, '').slice(0, 30);
const dir = path.resolve(process.env.BACKUP_DIR || path.join(process.cwd(), 'copias'));
const p = (n) => String(n).padStart(2, '0');
const d = new Date();
const name = `erp-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${reason === 'manual' ? '' : `-${reason}`}.dump`;
fs.mkdirSync(dir, { recursive: true });
const temp = path.join(dir, `${name}.parcial`);
execFileSync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--file=${temp}`], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PGHOST: process.env.DATABASE_HOST || 'localhost',
    PGPORT: String(process.env.DATABASE_PORT || 5432),
    PGUSER: process.env.DATABASE_USER || 'postgres',
    PGPASSWORD: process.env.DATABASE_PASSWORD || '',
    PGDATABASE: process.env.DATABASE_NAME || 'importadora',
  },
});
fs.renameSync(temp, path.join(dir, name));
console.log(`Copia creada: ${name}`);
