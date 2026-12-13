# D86: Alpine fijo en 3.22 porque trae el cliente de PostgreSQL 16 (mismo que la base).
FROM node:22-alpine3.22
WORKDIR /app
# D86: pg_dump y pg_restore (misma versión que la base) para las copias de seguridad.
RUN apk add --no-cache postgresql16-client && corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter backend build
EXPOSE 3000
CMD ["sh", "-c", "pnpm --filter backend init:db && pnpm --filter backend start:prod"]
