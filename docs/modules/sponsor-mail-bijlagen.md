# Bijlagen bij sponsormails

Bij **Templates** kun je standaardbijlagen toevoegen en uit de selectie verwijderen. Sla de template op om deze keuze te bewaren. Deze bestanden staan vervolgens klaar bij het versturen van een conceptvoorstel of sponsorovereenkomst met die template.

In het verzendvenster kun je de voorgeselecteerde bestanden controleren, extra bestanden uploaden en bestanden uit die ene verzending weglaten. De automatisch gemaakte voorstel- of overeenkomst-PDF gaat altijd mee. Een wijziging in dit venster past de template niet aan.

Er zijn maximaal vijf extra bijlagen mogelijk: PDF, PNG, JPG of WebP, maximaal 5 MiB per bestand en 10 MiB samen. Bestanden zijn alleen via geautoriseerd sponsorbeheer beschikbaar. Ze krijgen geen openbare downloadlink.

Bij het vastleggen van een verzending worden de gekozen bestanden, bestandsnamen en controlesommen bewaard. Een herhaalpoging gebruikt dezelfde inhoud en dezelfde verzendregistratie. Latere wijzigingen aan een template veranderen een eerdere verzending niet. Een bewuste nieuwe verzending gebruikt de huidige templatebijlagen; controleer de selectie opnieuw en voeg eventuele losse bestanden opnieuw toe.

Bestanden uit een template of verzending weglaten vernietigt de bijlagen van eerdere mails niet. In de verzendgeschiedenis kun je de vastgelegde selectie bekijken en downloaden.

## Beheer en uitrol

Drizzle-migratie `0035` voegt de private bijlageregistratie en de vaste bijlageselectie op beide soorten verzendingen toe. De normale productieprocedure voert deze migratie en de databaseprovisionering uit voor de webapp en worker. Er is geen afzonderlijke handmatige migratiestap.

Verzendingen met extra bijlagen krijgen een eigen taaksoort. Ook een herhaalverzoek vanuit een oudere webversie wordt door de database naar die taaksoort omgezet. Daardoor kan een oudere worker tijdens vervanging of terugrol de extra bestanden niet stilzwijgend overslaan; verwerking wacht dan op de nieuwe worker.
