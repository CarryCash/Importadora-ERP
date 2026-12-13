import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { json, urlencoded, static as serveStatic } from 'express';
import { join } from 'path';
import { applyHttpSecurity, cashierPortFromEnv } from './common/http-security';
import { createServer } from 'http';

async function bootstrap() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET debe configurarse con al menos 32 caracteres.');
  }
  if (!process.env.DATABASE_PASSWORD) {
    throw new Error('DATABASE_PASSWORD debe configurarse antes de iniciar el backend.');
  }

  const app = await NestFactory.create(AppModule, { bodyParser: false });
  applyHttpSecurity(app); // D83: cabeceras de seguridad y límite de peticiones
  // Fotos públicas de productos. D83: nunca se sirven listados, archivos ocultos ni se adivina el tipo.
  app.use('/uploads', serveStatic(join(process.cwd(), 'uploads'), { dotfiles: 'deny', index: false, setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
  // Los mensajes del agente de caja sobre el datáfono (D67) se firman sobre el cuerpo exacto.
  app.use(
    json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        if ((req as { url?: string }).url?.startsWith('/api/pos/card/agent/')) (req as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '2mb' }));
  const origins = (process.env.CORS_ORIGINS || 'http://localhost:3001')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });
  await app.listen(process.env.PORT ?? 3000);
  // D84: entrada para las cajas de la red local (aplicación «Caja»). Solo atiende las rutas del POS.
  const cashierPort = cashierPortFromEnv();
  if (cashierPort > 0) {
    const server = createServer(app.getHttpAdapter().getInstance());
    server.on('error', (error) => console.error(`No se pudo abrir el puerto de cajas ${cashierPort}:`, error.message));
    server.listen(cashierPort, process.env.POS_HOST || '0.0.0.0');
  }
}
bootstrap();
