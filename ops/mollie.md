# Mollie · accountinrichting en betaalroutes

De centrale inrichting staat onder `/beheer?koppeling=mollie#instellingen`. Alleen een actieve gebruiker met clubbrede instellingenrechten kan deze lezen of wijzigen. Sponsorbeheer of donateursinstellingen geven dat recht niet. De instellingen worden uitsluitend als privéwerkversie opgeslagen in `cms_records`, singleton `site-mollie`, module `mollieSettings`; gewone clubinstellingen vervangen deze registratie niet. Dit instellingenrecord bevat geen sleutels. Een ingevoerde API-sleutel wordt uitsluitend ter verificatie naar de server verstuurd en daar versleuteld bewaard; latere leesantwoorden bevatten alleen een gemaskeerde sleutelverwijzing.

`paymentsEnabled` staat standaard uit en wordt per test-/liveomgeving afzonderlijk geactiveerd. De opgeslagen activatie bepaalt of betaalopdrachten beschikbaar zijn; elke opdracht controleert opnieuw de actuele verbinding en betaalroute. De applicatie bevat geen meegeleverde Mollie-credentials. Een routevoorbeeld maakt geen betaalpoging aan. Een catalogus bevat uitsluitend daadwerkelijk opgehaalde providergegevens; er is geen knop die demoprofielen als echte verbinding laadt.

## Eigen API-sleutel koppelen

1. Open de Mollie-instellingen en kies **Test**. Kopieer de Test API-sleutel van je eigen websiteprofiel uit Mollie en gebruik **Opslaan en verifiëren**. Voor een gewone profielsleutel zijn geen organisatie-ID of balansregistratie nodig.
2. De server leest het bijbehorende profiel en de ontvangstmogelijkheden. Het wachtwoordveld wordt na de poging leeggemaakt; daarna toont het scherm uitsluitend de modus en laatste vier tekens van de opgeslagen sleutel.
3. Schakel de gewenste geldstromen in, kies het gecontroleerde profiel en sla de verdeling op. Gebruik daarna **Testbetalingen activeren**. Het bewaren van een sleutel activeert betalingen niet.
4. Koppel de Live API-sleutel afzonderlijk in **Live** en activeer daar expliciet **Livebetalingen activeren** wanneer de inrichting gereed is. Testactivatie verandert de liveomgeving niet.

Bij een openstaande factuur kan de bevoegde gebruiker daarna een betaallink maken. De betaler rekent af bij Mollie. De website verwerkt de webhook, controleert de betaling bij Mollie en werkt de factuur uitsluitend bij na een bevestigde **livebetaling**. Een geslaagde testbetaling krijgt wel een betaalstatus, maar laat de factuur openstaan; test- en livepogingen blijven gescheiden. **Verbinding controleren** ververst het profiel; de volledige sleutel wordt niet teruggestuurd. Met het prullenbakje bij de opgeslagen sleutel wordt die koppeling verwijderd en worden nieuwe betalingen voor die omgeving uitgeschakeld. Eerdere sleutels blijven versleuteld beschikbaar voor de verificatie van al aangemaakte betaalpogingen. Bestaande betaallinks worden hiermee niet bij Mollie geannuleerd.

De geheime sleutels staan in de afzonderlijke, met RLS afgeschermde tabel `cms_mollie_credentials`. AES-256-GCM beschermt de inhoud en koppelt de versleuteling aan modus, binding en gemaskeerde verwijzing. De sleutel voor deze versleuteling wordt met een eigen domein afgeleid uit de bestaande serverconfiguratie `SUPABASE_SECRET_KEY`. Bij rotatie van die serverconfiguratie moet de opgeslagen Mollie-toegang opnieuw worden versleuteld of opnieuw worden ingevoerd; bewaar de oude configuratie totdat lopende betaalpogingen zijn verwerkt. Sleutels en ciphertext verschijnen niet in CMS-projecties, revisies of audits.

## Webhook en zichtbare betaalstatus

De backoffice toont onder **Instellingen → Webhooks** de vaste ontvanger `/api/sponsorship/payments/webhook`. De applicatie geeft deze URL automatisch als `webhookUrl` mee bij elke nieuwe Mollie-betaling. Voor deze klassieke betaalmeldingen is geen aparte webhooksecret of accountbrede abonnementregistratie nodig. De bestaande betaalactivatie en scheiding tussen test/live blijven leidend. De URL is afkomstig uit de vertrouwde siteconfiguratie en kan niet door een browser worden omgeleid.

Een ontvangen callback bevat alleen een betaal-ID en bewijst geen betaalstatus. Alleen bekende betaalpogingen krijgen een coalesced verificatietaak; het ontvangstmoment staat in deze taak. De ontvanger schrijft niet naar de financieel vergrendelde betaalrij en wacht niet op een Mollie-netwerkaanvraag. De worker haalt de betaling onafhankelijk op met de oorspronkelijke credentialbinding en controleert profiel, modus, bedrag en referenties voordat hij de status of factuur bijwerkt.

Facturen en de betaalstatus tonen afzonderlijk **webhook ontvangen** en **door Mollie gecontroleerd**, plus de laatst gecontroleerde providerstatus en een eventuele controlefout. Bestaande betalingen hebben deze tijdstempels pas na een nieuwe melding of controle; de migratie verzint geen historisch bewijs. Een testbetaling boekt nooit een livefactuur af. Een terugbetaling of chargeback houdt de financiële controle zichtbaar. Samenvattingen en batchprojecties zijn beperkt tot de toegestane financiële bron en geselecteerde omgeving; sleutels, bevroren verzoeken en ruwe providerpayloads worden niet teruggestuurd.

Deze flow gebruikt de stabiele klassieke [Mollie-webhooks](https://docs.mollie.com/reference/webhooks) en het officiële [`webhookUrl`-veld bij betalingsaanmaak](https://docs.mollie.com/reference/create-payment), gecontroleerd op 30 november 2026.

Nieuwe factuurmails en hun PDF-bijlagen gebruiken een vaste persoonlijke URL op `/betaling/factuur`. Mollie-checkout voor een gewone betaling kan per betaalmethode snel verlopen (bij iDEAL/creditcard vermeldt Mollie 15 minuten); dit is geen vervaldatum van de factuur. De vaste ingang bevat een willekeurige 256-bit capability in het URL-fragment. De private `cms_invoice_payment_links`-rij bindt die aan de volledige financiële factuurhash en de uitgevende medewerker, zonder afhankelijkheid van een Mollie- of servertekenkey. Deze binding is onveranderlijk, de link kan alleen worden ingetrokken. RLS en grants houden de tabel buiten browser- en service-roletoegang; audit en statusprojecties bevatten geen capability.

Het openen van de pagina, status ophalen en PDF downloaden maakt geen betaling of capability aan en haalt geen Mollie-status op. Een expliciete betaalklik controleert de huidige bevoegdheid, factuur, betaalactivatie en actuele providerbetaling. Een open poging wordt hergebruikt; een definitief mislukte, geannuleerde of verlopen poging kan één nieuwe idempotente poging krijgen. Lopende, onzekere of te controleren betalingen blokkeren nieuwe pogingen. Betaalde/geannuleerde facturen, ingetrokken links, gewijzigde financiële archieven en ingetrokken uitgiftebevoegdheid kunnen geen betaling starten. Een nieuwe bevoegde medewerker moet bewust opnieuw uitgeven; een bestaande frozen-mailretry behoudt de oorspronkelijke uitgevende binding. Oude reeds vastgelegde mails en PDF-bytes blijven ongewijzigd; een oude directe checkoutlink kan alleen met een bewuste nieuwe factuurmail worden vervangen.

De back-upcontrole vereist ook de private capabilitytabel, zodat vaste links na een volledig databaseherstel behouden blijven. Zie de officiële [betaalstatus- en vervaldocumentatie](https://docs.mollie.com/docs/handling-payment-status); de applicatie verzint of verlengt geen Mollie-vervaldatum.

## Geavanceerde servertoegang

De optionele serverkoppeling en saldoregistratie staan ingeklapt onder **Geavanceerde serverkoppeling en saldi**. Deze toegang gebruikt uitsluitend de vaste namen `MOLLIE_TEST_TOKEN` en `MOLLIE_LIVE_TOKEN`. Elke naam vereist de overeenkomstige serverconfiguratie `MOLLIE_TEST_BINDING` of `MOLLIE_LIVE_BINDING`. De metadata is een JSON-object met:

| Veld | Betekenis |
| --- | --- |
| `clubId` | Letterlijk `duindorpsv`. |
| `organizationId` | De door de beheerder gecontroleerde echte Mollie-organisatie-ID. |
| `mode` | `test` of `live`, passend bij de vaste variabelenaam. |
| `authMode` | `advanced-token` of `profile-api-key`. |
| `credentialKind` | `advanced-access-token`, `oauth` of `profile-api-key`. |
| `currentProfileId` | Leeg voor onbeperkte organisatietoegang; anders het gecontroleerde vaste profiel. Verplicht voor een profielsleutel. |
| `scopes` | Alleen werkelijk toegestane `organizations.read`, `profiles.read`, `balances.read`, `payments.read`, `payments.write`. |
| `testmodeParameter` | Alleen `true` als deze concrete credential de modusparameter toestaat. Voor een gewone profielsleutel altijd `false`; een modusgebonden advanced token kan `false` vereisen. |

Dit is vertrouwde operatorconfiguratie. De browser kan deze binding of een willekeurige procesvariabele niet kiezen. De binding-ID is een HMAC over de metadata met de geheime credential; een sleutel- of bindingswijziging maakt oude catalogi en profiel-balansregistraties onbruikbaar. Bij iedere synchronisatie met organisatietoegang haalt de server eerst `GET /v2/organizations/me` op met `organizations.read`. Alleen een providerantwoord met `resource=organization` en exact de vastgelegde organisatie-ID geeft toegang tot het ophalen van de inventarissen. Een mismatch blokkeert de hele synchronisatie zonder de bestaande catalogus te overschrijven. De betaalroute gebruikt daarna deze providergecontroleerde organisatiebinding; een sleutel- of scopewijziging vereist opnieuw synchroniseren. Organisatiecontext wordt niet als een niet-bestaand veld op een betaalresponse gepresenteerd.

De bestaande hostinghelpers gebruiken onveranderlijke configuratiegeneraties en een vaste lijst toegestane GitHub Environment-namen. **Deze vier nieuwe namen worden nog niet door de bestaande workflows doorgestuurd.** Eerst moeten de hostbeheerder en een reviewer de configuratiegeneratie, de invoercontrole en private runtime-overdracht uitbreiden; daarna kunnen passende, afzonderlijke test/live-credentials veilig worden aangeleverd. Voeg de namen niet alleen aan de workflow toe: de oude hosthelper weigert onbekende configuratiesleutels. Dit is een resterende aansluitstap, geen uitgevoerde accountverbinding. Ontbrekende toegang laat de koppeling zichtbaar uit.

## Catalogus en bewijs

Na verificatie van de werkelijk geauthenticeerde organisatie volgt de server met organisatietoegang alle pagina's van `GET /v2/profiles` en `GET /v2/balances`. De providerstatus `verified/unverified/blocked` komt uit het profiel; `active/inactive`, valuta en modus komen uit de balans. Profielmodus wordt gecontroleerd uit het providerprofiel. Voor een organisatiecredential die testmodusparameters gebruikt, leest de adapter ieder profiel via het modusgebonden detailendpoint: de profielenlijst publiceert zelf geen `testmode`-parameter. Afwijkende of ontbrekende modi worden geweigerd.

`canReceivePayments` is een expliciete normalisatie: een geverifieerd profiel én minstens één door `GET /v2/methods` als beschikbaar teruggegeven methode, zonder een expliciet afwijzende of nog niet geactiveerde status. Daarom vereist de catalogus ook `payments.read`. Profielstatus alleen bewijst dit niet. De adapter stuurt voor een gewone profielsleutel geen `profileId` of `testmode`; organisatietoegang gebruikt alleen de toegestane parameters. De adapter verwerkt meer dan 200 records en stopt bij 10.000 records of 1.000 pagina's met een concrete fout. Bij een fout, verkeerde modus, ongeldige volgende pagina, herhaalde ID, gewijzigde binding of ingetrokken recht blijft de vorige catalogus behouden. Publicatie gebeurt pas na volledige ophaling in één database-transactie.

Een gewone profielsleutel leest alleen `/v2/profiles/me` en de eigen beschikbare betaalmethoden. Zij kan de organisatie niet via het organisatietoegang-endpoint verifiëren en geen organisatiebrede balansinventaris ophalen. Het scherm toont het gecontroleerde profiel en kan daarmee profielgebonden betalingen inrichten. Een balansinventaris is voor deze route niet vereist; de bestemming volgt het Mollie-profiel. De applicatie verzint geen primaire balans of profiel-balanskoppeling. Passende organisatietoegang blijft optioneel voor afzonderlijke saldoregistratie.

De afzonderlijke lijsten bewijzen geen profiel-balansrelatie. Een gebruiker registreert de al in Mollie gecontroleerde koppeling met herkomst en datum; de server legt deze vast als `manual`, met een auditregistratie van de actor. Er wordt geen `provider`-bewijs gegenereerd uit namen, volgorde of overeenkomstige IDs. Dit bewijst geen bankrekening of uitbetaling. Eén profiel, één gedeeld saldo of slechts één ingerichte stroom geeft geen bewijs van gescheiden saldi.

Routes vereisen een catalogus van maximaal 24 uur oud, maximaal vijf minuten toekomstige klokafwijking, een bekende ingeschakelde stroom, een bruikbaar profiel en een passende credentialbinding. Voor geavanceerde organisatietoegang is daarnaast een geregistreerde actieve EUR-balans in dezelfde omgeving vereist. Een gewone profielsleutel gebruikt het gecontroleerde eigen profiel zonder saldoclaim. Er is geen automatische terugval. De vaste codes zijn `sponsors`, `donations` en `webshop`; `donors` blijft uitsluitend de bestaande factuurnummerbron.

De worker controleert bij het starten en daarna iedere vijftien minuten of de catalogus van de actieve betaalomgeving minstens twaalf uur oud is. Alleen een bestaande, gebonden verbinding met ingeschakelde betalingen wordt via de lees-API vernieuwd; een verouderde catalogus vereist geen nieuwe API-sleutel. De verversing behoudt activering, geldstromen en eerdere profiel-balansregistraties voor dezelfde binding en nog bekende bestemmingen. Verdwenen profielen worden uitgeschakeld zonder terugval. Iedere onderhoudsronde heeft een gezamenlijke netwerktermijn van 45 seconden, zodat mailtaken verder kunnen. Bij een storing blijft de eerdere catalogus behouden en blijft de 24-uursgrens gelden. Een gelijktijdige instellingenwijziging of sleutelrotatie wint altijd; de worker activeert geen verbinding of betaalstroom. Het lezen van een publieke factuurlink of het openen van een CMS-venster doet geen providerverzoek.

## Verificatie en primaire documentatie

Unit: `tests/unit/mollie-settings.test.ts` controleert onder meer 251 profielen, meerdere balanspagina's, ontvangstmogelijkheden, scopefouten, ongeldige paginaverwijzingen, credentialrotatie en test/live-afscherming. Integratie: `tests/integration/mollie-settings.test.ts` gebruikt de geïsoleerde lokale Database/Auth en bewijst werkelijke rechten, herladen, atomair bewaren, intrekking tijdens synchronisatie, veilige samenvattingen, behoud bij algemene clubwijzigingen en bindingsrotatie. De aanvullende credentialtests controleren versleuteling, RLS, rotatie en activatie. Betaaltests controleren private statusinzage, herhaalde opdrachten, geverifieerde liveontvangsten en testbetalingen die de factuur niet afboeken. Browserchecks controleren sleutelvelden, gescheiden omgevingen en de factuurflow op desktop en mobiel. Providerantwoorden in deze tests zijn expliciete lokale testadapters; er worden geen Mollie-netwerktransacties uitgevoerd.

De adapter is opnieuw gecontroleerd tegen de op 19 november 2026 beschikbare OpenAPI-definities die in deze officiële Markdown-documenten zijn opgenomen:

- [Authenticatie en modus-/profielgebonden advanced tokens](https://docs.mollie.com/reference/authentication.md).
- [Werkelijk geauthenticeerde organisatie en `organizations.read`](https://docs.mollie.com/reference/get-current-organization.md).
- [Profielenlijst, paginering en scopes](https://docs.mollie.com/reference/list-profiles.md).
- [Profielobject, `mode` en `status`](https://docs.mollie.com/reference/get-profile.md).
- [Huidig profiel van een profielsleutel](https://docs.mollie.com/reference/get-current-profile.md).
- [Balansenlijst en modus](https://docs.mollie.com/reference/list-balances.md).
- [Balansobject, verplichte `mode`, `currency` en `status`](https://docs.mollie.com/reference/get-balance.md).
- [Betaalmethoden, `activated`, `profileId` en credentialgebonden `testmode`](https://docs.mollie.com/reference/list-methods.md).
