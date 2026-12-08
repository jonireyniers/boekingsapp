# Boekingsapp Lokeren — productversie (app/)

De echte productversie van de Boekingsapp Lokeren: geen voorbeeldzaken meer,
maar echte boekingen.

- **Klanten** boeken de eerste vrije plek bij aangesloten kappers,
  restaurants en schoonheidssalons in Lokeren — via de zoeker, per zaak,
  of via de AI-boekingsassistent in het Nederlands.
- **Zaken** melden zich zelf aan met hun diensten, prijzen en openingsuren,
  starten een gratis proefperiode van 30 dagen (daarna €30/maand excl. btw,
  geen commissie, maandelijks opzegbaar) en beheren in hun dashboard hun
  agenda, boekingen, geblokkeerde periodes, diensten en openingsuren.
- Beschikbaarheid is echt: openingsuren min echte boekingen min
  geblokkeerde periodes, in Europe/Brussels-tijd.

## Structuur

- `client/src/` — React-app (klantenweergave, AI-assistent, zakenportaal)
- `server/src/actions.ts` — alle serveracties (boeken, registreren, dashboard)
- `server/src/engine.ts` — categorieën, dienstsjablonen en de tijdslotmotor
- `server/src/schema.ts` + `drizzle/` — database (zaken, diensten,
  openingsuren, blokkades, boekingen)

De categorie-afbeeldingen (webp) en de gebouwde bundel staan niet in deze
map; die leven in de Muse-app zelf. De landingspagina voor zaken staat in
de hoofdmap van deze repository (`index.html`).
