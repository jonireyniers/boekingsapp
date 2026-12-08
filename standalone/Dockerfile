# Boekingsapp Lokeren — standalone (Docker)
# Multi-stage build: eerst alles bouwen, daarna een kleine runtime-image.

# ---------- Stage 1: build ----------
FROM node:20-slim AS build
WORKDIR /app

# Alleen package-bestanden eerst, zodat `npm ci` gecachet wordt.
COPY package.json package-lock.json ./
RUN npm ci

# Rest van de broncode (server, client, drizzle, tsconfigs).
COPY . .

# Bouwt server (tsc -> server/dist) en client (Vite -> client/dist).
RUN npm run build

# De migrate (`tsx server/src/migrate.ts` lokaal) draait in de runtime-image
# zonder tsx (devDependency). Compileer hem daarom hier expliciet naar
# gewone JavaScript, zodat de runtime hem met `node` kan draaien:
#   node server/dist/migrate.js
# (migrate.ts importeert db.ts/schema.ts; tsc neemt die imports mee.)
RUN npx tsc server/src/migrate.ts \
      --outDir server/dist \
      --rootDir server/src \
      --module nodenext \
      --target ES2022 \
      --moduleResolution nodenext \
      --esModuleInterop \
      --skipLibCheck

# ---------- Stage 2: runtime ----------
FROM node:20-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
# Alleen productie-dependencies (geen Vite, TypeScript, tsx, ...).
RUN npm ci --omit=dev

# Gebouwde server + client, migraties en de gecompileerde migrate-runner.
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
COPY --from=build /app/drizzle ./drizzle

# DATABASE_URL wordt NIET in de image gezet: meegeven als omgevingsvariabele
# (Fly.io secret, Render env var, of docker-compose).
EXPOSE 3000
CMD ["node", "server/dist/server.js"]
