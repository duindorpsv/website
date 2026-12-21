# Vacatures & vrijwilligers

Implementatie van de v79-overdracht op `d6ea6a23238e5308f2b4df59fb20dee8ca551bf4`. Het ontwerp is geport naar de bestaande productiearchitectuur; de prototype-opslag, voorbeeldvacatures, rolwisselaar en vaste personen zijn niet overgenomen.

## Gebruik

- Publiek: `/clubmuur/club/vacatures` en `/clubmuur/club/vacatures/<slug>`. Alleen de gepubliceerde snapshot wordt getoond. Sluitingsdagen zijn inclusief in Europe/Amsterdam. Reageren vereist geen account of cv.
- Backoffice: Cluborganisatie → Vacatures & vrijwilligers. Overzicht, Vacatures, Reacties, Belangstellenden en Instellingen. Voorzitter en secretaris krijgen daarnaast een kaart in hun bestuursdashboard, binnen hun actuele rechten.
- Een conceptwijziging verandert de live tekst niet. Publiceren en publiceren op een toekomstig moment vereisen afzonderlijk publicatierecht. De worker activeert de vastgelegde snapshot na hercontrole van de oorspronkelijke publiceerder, capaciteit en sluitingsdatum. Bij ingetrokken bevoegdheid blijft de bestaande live versie behouden; een nieuwe publicatie moet bewust worden ingepland.
- Iedere reactie bewaart de exacte openbare vacatureversie. Bij koppelen van algemene belangstelling blijft ook de oorspronkelijke bron behouden. Interne notities staan buiten de openbare CMS-bootstrap.
- Een kennismaking maakt of wijzigt één privé, ongepubliceerd jaaragendaconcept van 30 minuten. Tijdzone: Europe/Amsterdam; niet-bestaande/dubbelzinnige tijden vragen expliciete keuze. Een uitnodiging is een afzonderlijk opgeslagen bericht dat expliciet moet worden verstuurd.
- Plaatsing vereist de status ‘Afspraken gemaakt’. Persoon, clubfunctie, eventuele bestaande commissie, capaciteit, audit en overdrachtslijst vormen één transactie. Bestaande persoonsgegevens blijven ongewijzigd. Een nieuwe persoon is privé; er ontstaat geen account of openbaar profiel. Voor een bestuursfunctie bevestigt de behandelaar dat het benoemingsbesluit al is vastgelegd.

## Bevoegdheden en gelijktijdig gebruik

`vacancies` regelt inhoud en publicatie; `vacancy-applications` regelt kandidaatgegevens, opvolging, mail en privacy. Rechten zijn afzonderlijk instelbaar in accountbeheer. Eigenaarschap, vervanger, huidige commissieleden en teams begrenzen toegang; algemene beheerders en bestaande wildcards worden meegenomen. De persoonlijke bestuursrol voorzitter/secretaris verleent effectieve modulerechten zonder gedeelde rolgrants te herschrijven. Agenda- en personenregisterrechten blijven aanvullend vereist.

Schrijven vereist een operation-ID, payloadcontrole en recordversie. Herhaling controleert opnieuw de huidige bevoegdheid; dezelfde sleutel met andere invoer wordt afgewezen. Een conflict geeft 409 en laat het formulier open om te vergelijken of bewust op de nieuwe versie verder te werken. Plaatsingen op de laatste plek worden in de database geserialiseerd. Privé SSE-events bevatten uitsluitend een ondoorzichtige, gescopeerde revisie en veroorzaken een nieuwe geautoriseerde fetch. Gewijzigde of ingetrokken toegang wist oude privéprojecties; gewone updates overschrijven geen open concept.

## Mail en worker

Ontvangst schrijft de reactie, bevestigingsmail en eventuele beheermelding duurzaam in dezelfde database-transactie. Een providerstoring kan een opgeslagen reactie niet ongedaan maken. De beheermelding bevat alleen een referentie en beveiligde backofficelink, geen kandidaatcontact of motivatie. Persoonlijke berichten worden eerst opgeslagen en daarna afzonderlijk verstuurd naar het contactadres van de reactie.

De bestaande `cms_jobs`-worker verwerkt `vacancy-mail`; de onderhoudstaak draait iedere minuut. Statussen blijven onderscheiden: concept, wachtrij, verwerking, provideracceptatie, aflevering, mislukt, onzeker en geannuleerd. Alleen een geverifieerde providerwebhook geldt als afleverbevestiging. Open-/klikmeldingen zijn beschikbaar als providerinformatie, geen bewijs dat een persoon een bericht heeft gelezen. Een vroege webhook kan via de bestaande operation-correlatie worden geprojecteerd.

Vóór iedere verzendpoging worden actuele bevoegdheid, ontvanger, toestemming, dossierstatus en taaklease gecontroleerd. Dezelfde delivery houdt dezelfde provider-idempotentiesleutel. De eerste poging wordt vóór de netwerkoproep duurzaam vastgelegd; na 23 uur wordt een onbevestigde poging ‘onzeker’ en niet automatisch opnieuw verstuurd. De unieke delivery-operatiesleutel blijft bestaan als oude workerjobs worden opgeschoond. Test/developmentmail gebruikt de bestaande verplichte testontvanger en lokale verificatiesink.

Herinneringen staan standaard uit. Na inschakelen gaat maximaal één herinnering per achterstallige reactie, behandelaar en Amsterdamse kalenderdag in de wachtrij. De daadwerkelijke verzending controleert opnieuw de huidige toewijzing, open status en actiedatum. Oudere dagmeldingen worden niet alsnog verstuurd. Een actiedatum zonder tijd is pas de volgende Amsterdamse dag achterstallig.

## Termijnen en privacy

Er worden geen club- of wettelijke termijnen aangenomen: contacttermijn, bewaartermijn en pooltermijn beginnen leeg; automatische herinneringen uit. Een poolaanmelding is pas mogelijk nadat de club een pooltermijn heeft ingesteld en vereist een aparte, vooraf niet aangevinkte keuze.

- Contacttermijn: doel voor de eerste opvolgdatum van nieuwe reacties; geen gegarandeerde reactietijd.
- Bewaartermijn: dagen na de eerste afronding (`started`, `closed`, `withdrawn`, `no-match`). Actieve dossiers krijgen geen automatische verwijderdatum. Notities en gewone wijzigingen verlengen de termijn niet. Als de termijn pas later wordt ingesteld, rekent onderhoud vanaf het oorspronkelijke afrondmoment. Een al vastgelegde deadline wordt door een beleidswijziging niet stilzwijgend verlengd.
- Pooltermijn: afzonderlijke dagen vanaf de expliciete aanmelding voor andere rollen; geen verlenging door normale wijzigingen. Intrekken/verlopen stopt poolgebruik en bijbehorende wachtrijmails.
- Na de dossiertermijn worden contact, vrije tekst, notities, mailinhoud en jobpayloads beheerd gewist. Bij nog geldige pooltoestemming blijven uitsluitend naam en e-mailadres als minimale belangstelling tot de pooldeadline over; het oude dossier blijft gewist. Bewust heropenen van deze minimale belangstelling als actieve opvolging begint een nieuw dossierdoel. Verlopen pooltoestemming is geen reden om een nog actief, afzonderlijk behandeld dossier te wissen.
- Handmatig intrekken stopt openstaande mails. De beheerde anonimiseeractie wist kandidaattekst, contact, interne historie, mailinhoud en jobpayloads. De minimale referentie, openbare bronversie en audit blijven. Een eerder rechtsgeldig aangelegde persoon/clubfunctie en plaatsingsfeit in het centrale personenregister worden niet automatisch verwijderd; dat register heeft een eigen verantwoordelijkheid.

Intrekken en wissen verloopt via een bevoegde behandelaar in de backoffice; er is geen openbare zelfservicelink voor kandidaten. De mailhistorie toont maximaal de laatste 2.000 berichten voor de huidige kandidatenpagina; oudere berichten blijven onder hetzelfde bewaarbeleid vallen.

Er zijn geen bijlage-uploads in deze module. Als die later worden toegevoegd, moeten hun bestanden en verwijzingen aan dezelfde wisprocedure worden gekoppeld.

## Migratie en oplevering

Drizzle-migratie `0034_vacancies_volunteers` is additief en bevat tabellen, constraints, onveranderlijke publicaties/operaties, recordversietriggers en server-only RLS. De bestaande Drizzle-journal blijft de enige migratiegeschiedenis. De migratie maakt geen vacatures, kandidaten, accounts of gedeelde rolgrants aan. Doorloop de bestaande backup-, migratie-, provisioning-, readiness- en rollbackprocedure bij een afzonderlijk geautoriseerde release. Rol web en worker samen uit; er zijn geen nieuwe externe diensten of dependencies nodig. De bestaande mailconfiguratie en geverifieerde webhook worden hergebruikt.

Tests gebruiken uitsluitend fictieve gegevens binnen geïsoleerde lokale/CI-Supabase en de mailverificatiesink. Gebruik de fixtures uit `tests/helpers/vacancies-*.ts` alleen via de tests; voer geen prototypevoorbeelden of fixtures in productie in. Database-integratie en browserbewijs worden in de PR-checks uitgevoerd. Schermbeelden van de volledige browserflow komen in het verificatie-artifact onder `.runtime/screenshots/vacatures-v79`.
