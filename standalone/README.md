# Boekingsapp Lokeren — standalone

Dit is de standalone-versie van de Boekingsapp Lokeren: een boekingsapp voor
kappers, restaurants en schoonheidssalons in Lokeren, met onder andere
"eerste vrije plek"-boeking en een AI-chat die helpt een afspraak te vinden.

De app draait **zonder Muse-runtime**: een Hono-server op Node 20, een
Vite/React-client en een Postgres-database (Drizzle ORM). De server serveert
de gebouwde client statisch en biedt de API aan op `POST /api/<actie>`.

## Snel starten (lokaal, met Docker)

Vereisten: Docker met Compose.

```bash
docker compose up -d --build
docker compose run --rm app node server/dist/migrate.js
```

Open daarna [http://localhost:3000](http://localhost:3000).

Stoppen: `docker compose down` (de database blijft bewaard in het
`pgdata`-volume; `docker compose down -v` verwijdert ook de data).

## Lokaal draaien zonder Docker

Vereisten: Node 20+ en een Postgres 16-database (lokaal of elders).

```bash
cp .env.example .env   # pas DATABASE_URL aan naar je eigen Postgres
npm install
npm run migrate        # maakt de tabellen aan (via tsx)
npm run build          # server (tsc) + client (Vite)
npm start              # node server/dist/server.js
```

Open daarna [http://localhost:3000](http://localhost:3000).

Handige scripts (zie `package.json`):

| Script | Wat het doet |
| --- | --- |
| `npm run dev:server` | Server in watch-modus (`tsx watch`) |
| `npm run dev:client` | Vite dev-server op poort 5173 |
| `npm run typecheck` | Typecheck van client én server |
| `npm run migrate` | Migraties draaien tegen `DATABASE_URL` |
| `npm run build` | Server + client bouwen |
| `npm start` | Gebouwde server starten |

## Deploy naar Fly.io

Vereisten: een Fly.io-account en [flyctl](https://fly.io/docs/flyctl/).

```bash
fly launch --no-deploy          # kies/maak de app (pas de naam in fly.toml aan)
fly postgres create --name boekingsapp-lokeren-db --region ams
fly postgres attach boekingsapp-lokeren-db   # zet DATABASE_URL als secret
fly deploy
```

Let op:

- `fly.toml` bevat **geen** database-URL. Die komt als secret:
  `fly secrets set DATABASE_URL="postgres://..."` (of via
  `fly postgres attach`, zoals hierboven).
- De migraties draaien automatisch vóór elke deploy via de
  `release_command` in `fly.toml` (`node server/dist/migrate.js`).
- `fly.toml` staat op `auto_stop_machines = true` en
  `min_machines_running = 0`: de app gaat slapen bij inactiviteit en start
  vanzelf weer op bij een volgend bezoek (passend bij de gratis tier; de
  eerste pagina na een slaapperiode laadt daardoor wat trager).

## Deploy naar Render (gratis webservice) + Neon (gratis Postgres)

De app staat klaar voor deploy met de Blueprint in
[`render.yaml`](render.yaml) (één gratis Docker-webservice, regio
Frankfurt). De database draait **niet** op Render zelf, maar op Neon
(gratis Postgres): Render's eigen gratis Postgres vervalt na 30 dagen,
Neon's gratis tier niet.

### Stap 1 — Gratis Neon-project aanmaken

1. Maak een gratis account op [neon.tech](https://neon.tech) en maak een
   nieuw project (regio: EU, bv. Frankfurt — dicht bij de Render-service).
2. Maak een database aan (bv. `boekingsapp`) en kopieer de
   **connection string** (uit het Neon-dashboard, "Connection string").
   Bewaar hem; je hebt hem in stap 3 nodig. Er staat geen echte
   connection string in deze repo: `render.yaml` declareert `DATABASE_URL`
   met `sync: false`, zodat Render er bij de deploy om vraagt.

### Stap 2 — Repo naar GitHub pushen

Push de repo `jonireyniers/boekingsapp` naar GitHub (inclusief de map
`standalone/` met `render.yaml`, `Dockerfile` en de broncode). Deze stap
gebeurt buiten deze handleiding om; zonder push kan Render de code niet
zien.

### Stap 3 — Blueprint deployen in Render

1. Maak een gratis account op [render.com](https://render.com) en koppel
   je GitHub-account.
2. In het Render-dashboard: **New → Blueprint** → kies de repo
   `jonireyniers/boekingsapp`.
3. Vul bij **Blueprint Path** in: `standalone/render.yaml`
   (Render zoekt een Blueprint standaard als `render.yaml` in de
   repo-root, maar je kunt bij het aanmaken een eigen pad opgeven).
4. Klik **Apply** / **Deploy Blueprint**. Render vraagt nu om de waarde
   van `DATABASE_URL` (omdat die in `render.yaml` op `sync: false`
   staat): plak hier de Neon-connection string uit stap 1.
5. Wacht tot de deploy klaar is. De eerste build duurt enkele minuten
   (Docker-build: `npm ci`, server- en client-build).

**Alternatief zonder Blueprint** (handmatige webservice): Render-dashboard
→ **New → Web Service** → repo `jonireyniers/boekingsapp` → Environment:
**Docker** → **Root Directory**: `standalone` → **Dockerfile Path**:
`./Dockerfile` → plan **Free** → regio **Frankfurt** → environment
variables `DATABASE_URL` (Neon-connection string) en `NODE_ENV`
(`production`) → **Create Web Service**.

### Stap 4 — Migraties draaien (handmatig, één keer)

Let op: Render's `preDeployCommand` (migraties automatisch vóór elke
deploy) werkt alleen op **betaalde** webservices, dus op het gratis plan
moeten de migraties handmatig:

1. In het Render-dashboard: open de service → **Shell**.
2. Draai: `node server/dist/migrate.js`
3. Controleer dat de output eindigt met `Migraties voltooid.`

(De Dockerfile compileert `migrate.ts` al naar `server/dist/migrate.js`;
in de container is geen `tsx`, dus `npm run migrate` werkt daar niet.
Lokaal blijft `npm run migrate` wel werken.)

### Stap 5 — Controleren

1. Open de service-URL (bv.
   `https://boekingsapp-lokeren.onrender.com`). De app serveert de
   gebouwde client op `/` (ook de health check van Render gebruikt `/`).
2. Doe de functionele controle: registreren → inloggen met code →
   dienst/uren beheren → boeken via "eerst vrij" en via tijdslot →
   dubbele boeking geweigerd → annuleren → AI-chat.
3. Bij een volgende deploy (bv. na een push naar GitHub) draait Render
   automatisch opnieuw; de migraties hoef je alleen opnieuw te draaien
   als er nieuwe `.sql`-bestanden in `drizzle/` bij zijn gekomen.

### Gratis-beperkingen van deze combinatie

- **Render-service slaapt na 15 min inactiviteit.** Het eerste bezoek
  daarna duurt ~1 min tot de service wakker is; daarna draait hij
  normaal.
- **Neon-compute slaapt na 5 min inactiviteit.** De eerste
  databaseverbinding daarna duurt enkele seconden extra (wake-up van de
  compute). Dit merk je bv. als de eerste boekingspoging na een pauze
  even traag is.
- **Stel geen `PORT` in.** Render kent zelf een poort toe via de
  omgevingsvariabele `PORT` en de server leest die (`process.env.PORT`,
  fallback 3000). Een vaste `PORT=3000` in Render zou de health check
  breken, omdat Render's proxy dan naar de verkeerde poort kijkt.
- **Geen automatische migraties** op het gratis plan (zie stap 4).

## Omgevingsvariabelen

| Variabele | Verplicht | Voorbeeld |
| --- | --- | --- |
| `DATABASE_URL` | Ja | `postgres://boekingsapp:boekingsapp@localhost:5432/boekingsapp` |
| `PORT` | Nee (standaard 3000) | `3000` |
| `NODE_ENV` | Nee | `production` |

Er zijn geen andere secrets nodig: geen e-mail-, sms- of betaalprovider.

## Beperkingen (eerlijk gezegd)

- **Geen e-mail- of sms-meldingen.** Boekingen en annuleringen worden
  alleen in de app getoond; er gaat geen bevestiging naar klant of zaak.
- **Geen betalingen.** Er is geen betaalprovider gekoppeld; boeken is gratis
  en er wordt niets afgerekend.
- **AI-chat is regelgebaseerd, zonder LLM.** De chat haalt categorie, datum
  en tijd uit je bericht met vaste regels (keyword-extractie) en stelt
  daarna de eerste vrije plek voor. Hij begrijpt geen vrije, genuanceerde
  taal zoals een taalmodel dat doet.
- **Gratis tiers slapen en zijn klein.** Op Fly.io (gratis tier) stopt de
  app bij inactiviteit en is de database beperkt in grootte; op Render
  slaapt de gratis web service na 15 min inactiviteit (eerste bezoek
  daarna ~1 min wakker worden) en op Neon slaapt de gratis compute na
  5 min inactiviteit (eerste databaseverbinding daarna enkele seconden
  trager). De eerste pagina na zo'n slaapperiode laadt trager. Er is geen SLA of gegarandeerde uptime.
- **Live database-test staat nog open.** De migraties en de app zijn nog
  niet tegen een echte Postgres getest tot de eerste deploy; de
  functionele controle (registreren → inloggen met code → dienst/uren
  beheren → boeken via "eerst vrij" en via tijdslot → dubbele boeking
  geweigerd → annuleren → AI-chat) moet bij die eerste deploy gebeuren.
