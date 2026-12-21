# Sponsorafspraken en wekelijkse overzichten

Uitvoering groepeert afspraken per sponsor. **Nog te doen** en de navigatieteller bevatten uitsluitend niet-afgeronde taken waarvan de eigen overeenkomst volledig is ondertekend, bij dezelfde bestaande sponsor hoort en waarvan alle actieve facturen betaald zijn. Ondertekende maar nog onbetaalde afspraken behouden hun voortgang en staan met **Wacht op betaling** in **Alle afspraken**. Onbevestigde afspraken staan daar als **Concept**. Het sponsordossier gebruikt dezelfde betaalcontrole en statussen. De relatiestatus van een sponsor is geen bewijs van ondertekening of betaling.

De persoonlijke weekmail blijft eenmaal per week op maandag om 12:00 uur in Europe/Amsterdam gepland. Het overzicht heeft drie vaste onderdelen:

- Uit te voeren taken uit ondertekende overeenkomsten waarvan alle actieve facturen betaald zijn. Alleen de expliciet toegewezen taakverantwoordelijke krijgt deze taken.
- Conceptvoorstellen en overeenkomsten die nog op een handtekening wachten, voor de relatiebeheerder. Een formele overeenkomst vervangt het onderliggende voorstel in dit overzicht.
- Open facturen en nog te factureren ondertekende overeenkomsten, voor de relatiebeheerder of gekoppelde taakverantwoordelijke.

Een betaalpoging bij Mollie is geen betaalbewijs: de factuuradministratie bepaalt de betaling. Geannuleerde facturen tellen niet mee. Bij termijnbetalingen moeten alle actieve termijnen betaald zijn voordat uitvoeringsacties bovenaan verschijnen. Zonder factuur verschijnt de overeenkomst als **Nog te factureren**, zonder verzonnen factuurbedrag. Een geheel leeg overzicht wordt niet verstuurd; een overzicht met uitsluitend afwachtende voorstellen of betalingen wel.

Migratie 0037 voegt twee private JSON-lijsten toe aan de bestaande weekherinneringen. Bestaande actie-only berichten blijven leesbaar. Alle drie onderdelen, ontvanger en bericht worden vóór de eerste verzendpoging onveranderlijk vastgelegd. Herhaalde pogingen gebruiken dezelfde inhoud en idempotentiesleutel. Gewijzigde rechten, verantwoordelijkheid, betaling of documentstatus kunnen een verouderde herhaalpoging annuleren. Een geaccepteerde mail en een afgeronde weekscan worden niet opnieuw uitgevoerd.

Validatie: selector- en template-unitcontroles, bestaande en nieuwe workerintegraties voor gemengde/pending-only overzichten en onveranderlijkheid, plus browserproeven van de uitklaplijsten en de e-mailopmaak op desktop en mobiel. Echte productiemails worden niet als proef verstuurd.
