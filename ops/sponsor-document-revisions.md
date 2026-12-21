# Sponsorvoorstellen en overeenkomsten herzien

Bij een verstuurd voorstel of een nog niet ondertekende overeenkomst maakt het
potlood een nieuwe, bewerkbare herziening. Na bevestiging wordt de eerdere versie
ingetrokken. De nieuwe versie opent in de bestaande voorstelwizard; bedragen,
regels en afspraken kunnen daar worden aangepast en via de bestaande mailcomposer
opnieuw worden verstuurd.

Concepten kunnen rechtstreeks worden bewerkt en verwijderd. Bij vastgelegde
documenten betekent verwijderen **intrekken**: de oorspronkelijke documentinhoud,
verzendhistorie en PDF blijven bewaard. Een intrekking zonder herziening verstuurt
geen e-mail. Een herziening versturen is een afzonderlijke, bewuste actie.

Iedere herziening heeft een eigen documentidentiteit en een verwijzing naar de
vorige versie. Een nieuwe overeenkomst krijgt een eigen nummer en vereist nieuwe
ondertekeningen. Een overeenkomst met een bestaande handtekening wordt niet via
deze functie gewijzigd of ingetrokken.

Intrekken en een herziening aanmaken gebeuren onder dezelfde transactielocks als
ondertekenen. De server controleert actuele rechten en de verwachte recordversie.
Oude ondertekenlinks en open verificatiecodes worden ingetrokken. Nog wachtende
verzendingen worden geannuleerd; reeds geaccepteerde e-mails en hun exacte bijlagen
blijven historie. Een al ontvangen e-mail kan niet uit de mailbox worden gehaald.

De wijziging gebruikt optionele metadata in de bestaande versiegecontroleerde
sponsorgegevens. Er is geen nieuwe tabel, geen backfill en geen automatische
herverzending van bestaande documenten.

Na gebruik van de nieuwe voorstelstatus `withdrawn` moet een teruggezette
applicatieversie deze status kunnen lezen. Oudere versies zonder die ondersteuning
zijn geen geschikte rollbackkandidaat. Zet ingetrokken bronnen niet terug op
`sent` om een oudere applicatie passend te maken; herstel de applicatie vooruit of
gebruik een compatibele release met behoud van de intrekkingen en historie.

## Ondertekenlinks

Een sponsor krijgt 90 dagen vanaf de aanmaak van de persoonlijke link. De e-mail
vermeldt de vervaldatum in Nederlandse tijd. Een technische verzendpoging gebruikt
dezelfde link en eindtijd. De e-mailcode blijft tien minuten geldig. In het
overeenkomstenoverzicht, het dossier en het portaal betekent geel dat de sponsor
nog moet tekenen en blauw dat de sponsorcommissie aan de beurt is.

Migratie 0038 verlengt bestaande links van geaccepteerde verzendingen eenmalig
tot dezelfde grens van 90 dagen vanaf aanmaak, ook als de oude vervaldatum al is
verstreken. Alleen open overeenkomsten zonder handtekeningen komen in aanmerking.
Ingetrokken en gebruikte links blijven ongemoeid. De migratie verandert uitsluitend
de vervaldatum en verstuurt geen mail. Eerdere mails blijven de oude datum tonen.
Een teruggedraaide applicatie leest de aangepaste vervaldatums uit de database.
