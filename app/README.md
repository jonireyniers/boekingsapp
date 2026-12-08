# Boekingsapp Lokeren — app

De productversie van Boekingsapp Lokeren als statische webapp: klanten boeken
online, zaken beheren hun diensten, openingsuren en boekingen.

## Openen

Open `index.html` in een browser (dubbelklikken volstaat, werkt ook vanaf
`file://`), of bekijk hem via GitHub Pages op
`https://jonireyniers.github.io/boekingsapp/app/`.

Er is geen build-stap en geen externe afhankelijkheid: gewone HTML, CSS en
JavaScript.

## Wat kan de app?

- **Boeken:** kies een zaak, een dienst, een dag en een tijdstip. Vul je naam,
  telefoon en e-mail in en je boeking wordt aangevraagd. Een geboekt moment is
  meteen bezet voor iedereen — dubbele boekingen zijn onmogelijk.
- **Eerst vrij:** kies een type zaak (kapper, schoonheidssalon, restaurant) en
  de app toont de eerste vrije plekken in Lokeren, te beginnen met het eerst
  beschikbare moment.
- **Mijn boekingen:** zoek je boekingen op met je telefoonnummer of
  e-mailadres en annuleer ze zelf.
- **Voor zaken:** meld je zaak aan met naam, type, contactpersoon, e-mail en
  telefoon. Daarna voeg je diensten toe (naam, duur, prijs) en stel je je
  openingsuren in per weekdag.
- **Dashboard:** overzicht van je komende boekingen met klantgegevens,
  boekingen bevestigen of annuleren, diensten en openingsuren beheren.
- **Prijzen:** 30 dagen gratis testen, daarna €30 per maand (excl. btw),
  geen commissie, maandelijks opzegbaar.

## Voorbeelddata

De app start met vier demo-zaken uit Lokeren (twee kappers, een
schoonheidssalon en een restaurant), zodat hij meteen werkt. Ze zijn duidelijk
gemarkeerd als demo. Via “Herstel voorbeelddata” onderaan de pagina zet je de
demo terug.

## Eerlijke kanttekening

Dit is de **demo-versie** van de app: boekingen en zaken worden bewaard in de
browser zelf (localStorage). Ze zijn alleen zichtbaar op het apparaat en in de
browser waarin ze gemaakt zijn. Zaken en klanten zien elkaars boekingen dus
niet automatisch.

De echte versie met **gedeelde boekingen** — waarbij een boeking van een klant
meteen in het dashboard van de zaak verschijnt — draait in de hosted versie
van Boekingsapp Lokeren.

## Bestanden

- `index.html` — structuur van de app (Nederlands)
- `app.js` — alle logica: registratie, diensten, openingsuren, boeken,
  “Eerst vrij”, dashboard, annuleren, voorbeelddata
- `styles.css` — styling
