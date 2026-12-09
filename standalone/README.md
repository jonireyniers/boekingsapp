# Boekingsapp — standalone

Dit is de standalone-versie van de Boekingsapp: een boekingsapp voor
kleine handelaars in elke gemeente — kappers, restaurants,
schoonheidssalons en andere zaken met afspraken. Klanten boeken de
"eerste vrije plek" of een concreet tijdstip, met of zonder een
voorkeursmedewerker; zaken beheren hun agenda, diensten, medewerkers,
klanten en statistieken in een dashboard. Er is ook een AI-chat die helpt
een afspraak te vinden.

De app draait **zonder Muse-runtime**: een Hono-server op Node 20, een
Vite/React-client en een Postgres-database (Drizzle ORM). De server serveert
de gebouwde client statisch en biedt de API aan op `POST /api/<actie>`.

**Migraties en voorbeeldzaken gebeuren automatisch bij het opstarten:**
bij elke start voert de server alle openstaande migraties uit
(`drizzle/`, idempotent via een tracking-tabel) en als de database nog
leeg is, worden er voorbeeldzaken aangemaakt (zie
[Voorbeeldzaken](#voorbeeldzaken)). Er is dus geen shell-toegang nodig
om de app na een deploy werkend te krijgen.

## Wat de app kan

**Voor klanten**
- "Eerste vrije plek" per behandeling, of boeken per zaak met datum- en
  tijdslotkeuze — met keuze van medewerker ("om het even wie" of een
  specifieke medewerker).
- Zoeken en filteren op gemeente, categorie, maximumprijs, minimumscore
  en "alleen eerst vrij"; sorteren op eerst vrij of best beoordeeld.
- Zaakpagina's met foto, diensten en prijzen, openingsuren, score en
  reviews.
- Elke boeking krijgt een **referentiecode**; boekingen zijn op te zoeken
  met die code en toe te voegen aan de agenda als **.ics-download**.
- Eigen boekingen bekijken en annuleren via telefoonnummer (met het
  annuleringsbeleid van de zaak: gratis tot X uur vooraf).
- Na een afgelopen boeking de zaak beoordelen (1–5 sterren + tekst,
  één review per boeking).
- AI-chat (regelgebaseerd, zonder LLM) die helpt de eerste vrije plek
  te vinden.

**Voor zaken**
- Aanmelden met diensten, prijzen en openingsuren; inloggen met een
  toegangscode.
- **Medewerkers** toevoegen, met per dienst een toewijzing (of "iedereen")
  en eigen blokkades per medewerker.
- **Pauzes** (bv. lunch) per dag en een **buffertijd** tussen afspraken
  (per zaak of per dienst).
- **Klantenbeheer**: klantenlijst met boekingsgeschiedenis, notities per
  klant en no-show-markering.
- **Statistieken**: omzet per dag/week/maand, bezettingsgraad,
  populairste diensten, komende boekingen, annuleringen en no-shows.
- Agenda met boekingen (met referentiecode, medewerker en review-status),
  blokkades, diensten- en profielbeheer (gemeente, postcode,
  annuleringstermijn, buffertijd).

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
| `npm run migrate` | Migraties draaien tegen `DATABASE_URL` (idempotent) |
| `npm run seed` | Voorbeeldzaken aanmaken (alleen als de database leeg is) |
| `npm run build` | Server + client bouwen |
| `npm start` | Gebouwde server starten |

## Voorbeeldzaken

Bij een lege database maakt de server bij het opstarten automatisch 5
voorbeeldzaken aan (na de migraties), duidelijk herkenbaar als voorbeeld
(slug begint met `voorbeeld-`, blurb begint met `Voorbeeldzaak — `):

| Zaak | Gemeente |
| --- | --- |
| Kapsalon Voorbeeld (Emma, Lotte) | Lokeren |
| Restaurant Voorbeeld | Gent |
| Schoonheidssalon Voorbeeld (Sophie) | Sint-Niklaas |
| Kapsalon Voorbeeld Aalst (Jonas) | Aalst |
| Restaurant Voorbeeld Dendermonde | Dendermonde |

Elke zaak heeft diensten met prijzen, openingsuren (met lunchpauze waar
van toepassing) en een toegangscode. **Toegangscode voor alle
voorbeeldzaken: `demo1234`** (demo-code, geen geheim — zo kan je meteen
inloggen op een voorbeeld-dashboard om te zien hoe het eruitziet).

Handmatig seeden kan ook (idempotent — doet niets als er al zaken zijn):

```bash
npm run seed
```

Zodra er een echte zaak is aangemeld, gebeurt er niets meer met de seed:
de check is "alleen als de businesses-tabel leeg is".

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

### Stap 4 — Migraties en voorbeeldzaken (automatisch)

Niets te doen: de server voert bij het opstarten automatisch alle
openstaande migraties uit (idempotent, via een tracking-tabel) en maakt
bij een lege database de voorbeeldzaken aan (zie
[Voorbeeldzaken](#voorbeeldzaken)). Na de eerste deploy staan de
tabellen er dus vanzelf. Handmatig kan het nog steeds via de
Render-Shell: `node server/dist/migrate.js` (en `npm run seed` werkt
lokaal, niet in de container omdat daar geen `tsx` is).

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

## Deploy naar Railway (gratis plan) + Neon (gratis Postgres)

De app draait op dit moment live op Railway (gratis plan, $5 gebruik
per maand, geen creditcard nodig) met de Neon-database hierboven.

1. Maak een gratis account op [railway.com](https://railway.com) en
   koppel je GitHub-account.
2. **New Project → Deploy from GitHub repo** → kies
   `jonireyniers/boekingsapp`.
3. Stel de service in: **Root Directory** `standalone` (daar staat de
   app + `Dockerfile`; Railway gebruikt die Dockerfile automatisch).
4. Zet de omgevingsvariabele `DATABASE_URL` op de Neon-connection
   string uit de Neon-stap hierboven.
5. **Generate Domain** in de service-instellingen voor een publieke URL
   (bv. `https://boekingsapp-production.up.railway.app`).
6. Deploy: Railway bouwt de Docker-image en start de server. Bij het
   opstarten draaien de migraties automatisch en worden bij een lege
   database de voorbeeldzaken aangemaakt — er is geen shell-stap nodig.

Gratis-beperkingen: de service slaapt na 5–10 min inactiviteit (eerste
bezoek daarna duurt even tot hij wakker is); er is geen regiokeuze en
geen eigen domein op het gratis plan. Na 30 dagen proef gaat het
account over op het gratis plan ($5/maand); als het tegoed op is,
stopt de service tot de volgende cyclus.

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
- **Live database-test staat nog open.** De migraties, de seed en de app
  zijn nog niet tegen een echte Postgres getest tot de eerste deploy met
  de nieuwe code; de server migreert en seedt nu automatisch bij het
  opstarten, dus de functionele controle (registreren → inloggen met
  code → dienst/uren/medewerkers beheren → boeken via "eerst vrij" en
  via tijdslot, ook met medewerkerkeuze → dubbele boeking geweigerd →
  annuleren → review plaatsen → statistieken bekijken) moet bij die
  eerste deploy gebeuren.
