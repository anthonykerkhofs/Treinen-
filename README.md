# Treinzicht

Live kaart van treinen in Europa, met landsgrenzen, vertrektijden per station en storingen.

| Land | Bron | Positie |
|---|---|---|
| Finland | Fintraffic / digitraffic.fi (open data, CC BY 4.0) | Echte GPS van de trein |
| Overige Europese landen (o.a. België, Nederland, Duitsland, Frankrijk, Zwitserland, Oostenrijk, Denemarken, ...) | Transitous (open, gemeenschapsproject) | Berekend uit dienstregeling en realtime vertraging |

**Extra voor België: Infrabel Open Data** (licentie CC0, geen account nodig)

| Wat | Waar je het ziet |
|---|---|
| Alle stations en stopplaatsen | Op de kaart en in de tab Stations, met vertrektijden |
| Stiptheid van gisteren (ruwe gegevens D-1) | Tab Infrabel, per station (percentage op tijd, gemiddelde vertraging) en per trein (dezelfde trein gisteren, met de vertraging per halte) |
| Spoornet met lijnnummers (lijnsecties) | Kaartlaag, standaard aan; lijnnummers verschijnen als je inzoomt |
| Overwegen | Kaartlaag, standaard uit; aanzetten via het lagenmenu of de tab Infrabel |
| Nationale stiptheid per maand | Tab Infrabel |
| Belangrijkste incidenten | Tab Infrabel (maandelijks bijgewerkt) |

**Hinder op het Belgische spoor** (tab België en kaartlaag, standaard aan)

| Wat | Bron | Op de kaart |
|---|---|---|
| Storingen nu | NMBS-berichten via iRail, elke 5 minuten | Rode lijn of rode driehoek |
| Geplande werken | NMBS-berichten via iRail | Gele stippellijn |
| Werken op lange termijn | Infrabel, langetermijnplanning van tijdelijke capaciteitsbeperkingen (vanaf zes maanden vooruit) | Grijze stippellijn, standaard uit |

De berichten van de NMBS zijn gewone tekst. Treinzicht herkent de stationsnamen in het bericht en tekent het traject ertussen over het spoornet van Infrabel. Bij één station verschijnt een driehoek, en een bericht zonder herkenbare plaats staat alleen in de lijst. Het blijft een afleiding: open altijd het originele bericht (knop in het detailvenster) voor de juiste informatie.

Deze Infrabel-gegevens zijn niet live: de stiptheid gaat altijd over gisteren. De server haalt ze op bij het opstarten en daarna elke 6 uur.

In België, Nederland en Duitsland bestaat geen open bron met GPS-posities van treinen. Daar berekent Treinzicht waar een trein moet zijn op basis van de dienstregeling en de actuele vertraging. Dat klopt meestal goed, maar bij storingen of onverwachte stops kan de echte positie afwijken. Op de kaart en in het detailvenster staat telkens of een positie **GPS** of **geschat** is.

## Voorwaarden van Transitous: lees dit eerst

Transitous is gratis, maar alleen onder deze voorwaarden:

1. **Openbare code.** De code moet openbaar zijn onder een open-sourcelicentie. Daarom zit er een `LICENSE`-bestand (MIT) bij, en moet je GitHub-repository **Public** zijn, niet Private.
2. **Contactgegevens.** De server stuurt bij elk verzoek mee wie hij is. Zet in Render de variabele `CONTACT` op je e-mailadres of je GitHub-link. Standaard staat daar `https://github.com/anthonykerkhofs`.
3. **Bronvermelding.** De pagina toont een zichtbare link naar transitous.org/sources. Laat die staan.
4. **Niet-commercieel.** Commercieel gebruik is niet toegestaan.
5. **Zuinig gebruik.** De server vraagt alleen data op zolang iemand de kaart bekijkt, en dan om de 90 seconden. Wordt het veel gebruikt, neem dan contact op met Transitous via hun Matrix-kanaal (zie transitous.org/api).

## Online zetten op Render

1. Maak op GitHub een nieuwe repository `treinzicht` en kies **Public**.
2. Klik op **uploading an existing file**, sleep de inhoud van deze map erin (ook `LICENSE`) en klik op **Commit changes**.
3. Ga in Render naar **New** en dan **Blueprint**, kies `treinzicht` en klik op **Deploy Blueprint**.
4. Ga in Render naar de dienst `treinzicht`, dan **Environment**, en voeg de variabele `CONTACT` toe met je e-mailadres of GitHub-link. Klik op **Save Changes**.
5. Open het adres dat eindigt op `.onrender.com`.

## Hoe het werkt

- **Finland:** elke 15 seconden de laatste GPS-posities van alle treinen, plus om de paar minuten het type, vertrek- en eindstation.
- **Overige landen:** de server haalt alleen de gebieden op die iemand op de kaart bekijkt, in vakken van ongeveer 250 bij 280 km (uitgezoomd grotere vakken met alleen de belangrijkste treinen). Elk vak wordt hoogstens om de 90 seconden vernieuwd, en per ronde hoogstens 10 vakken. Zo blijft het verbruik bij Transitous laag.
- **Meldingen:** bij een trein of station zie je de meldingen die de vervoerder publiceert (storingen, werken), in het Nederlands als de vervoerder een vertaling heeft.
- **Finland:** spoorwerken en verkeersbeperkingen (RUMA) en reizigersberichten van Fintraffic staan als hinder op de kaart.
- **Nederlandse namen:** Belgische stations staan altijd met hun Nederlandse naam (via Infrabel), en Transitous wordt in het Nederlands bevraagd.
- **Stations:** de vertrektijden worden pas opgehaald als je een station aanklikt en daarna een minuut bewaard.
- Goederentreinen zijn alleen in Finland zichtbaar; in de andere landen staan die niet in de open dienstregeling.

## Instellingen (optioneel, via Environment in Render)

| Variabele | Wat het doet | Standaard |
|---|---|---|
| `CONTACT` | Je e-mail of GitHub-link voor Transitous | GitHub-profiel |
| `TRANSITOUS_EVERY` | Seconden tussen twee updates voor BE/NL/DE | `90` |
| `TRANSITOUS_ZOOM` | Detailniveau van de opvraging bij inzoomen (hoger = meer kleine treinen, zwaarder) | `8` |
| `TRANSITOUS_MAX_TILES` | Hoeveel vakken per ronde hoogstens worden opgehaald | `10` |

## Station toevoegen

Zet in `stations.js` een regel bij, bijvoorbeeld:

```js
{id:'aalst',name:'Aalst',cc:'BE',lat:50.9425,lon:4.0397,size:2},
```
