# Factuurhotfix boven op de actieve tekenlinkhotfix

Deze opvolging gebruikt de bestaande rootless productieomgeving en beheerverbinding als `danny`, zonder GitHub. Zij behoudt de actieve tekenlinkversie als directe terugvalversie. De geregistreerde GitHub-release en configuratiegeneratie blijven behouden. De diagnoseverbinding op poort 2222 kan geen pakket installeren; de uitvoering gebruikt de bestaande beheerverbinding op poort 22 met `sudo`.

In Facturen bij Sponsoring en Donateurs staat **Factuur versturen**, met **Opnieuw versturen** en verzendgeschiedenis. De server controleert de vastgelegde factuur, de live-betaalstroom en de actuele Mollie-status. De ontvanger krijgt een PDF en een directe Mollie-knop, zonder portaalinlog. Betaalde/geannuleerde facturen en betalingen in behandeling of ter controle worden geblokkeerd; een definitief verlopen/mislukte poging kan bij een bewuste nieuwe verzending worden vernieuwd. Testlinks worden niet als factuurverzoek verzonden.

Migratie 0029 voegt een private, onveranderlijke verzendregistratie toe met de exacte mail, PDF en provider-idempotentiesleutel. Technische retries behouden dezelfde inhoud en blijven binnen 23 uur na de eerste providerpoging; een bewuste herverzending krijgt een nieuwe registratie. Provideracceptatie bewijst geen aflevering in de inbox. Het oorspronkelijke donateursarchief blijft intact; mail en download gebruiken een afgeleide PDF met dezelfde financiële gegevens en de geschikte betaallink. Een eerder ontvangen PDF kan later een verlopen Mollie-link bevatten; verstuur de factuur dan bewust opnieuw.

De oude losse donateursverzendopdracht gaat via de nieuwe route. Eerder ingeplande oude mailtaken stoppen zonder providercontact en tonen een melding om de factuur via de nieuwe knop te versturen. Er worden tijdens installatie geen historische facturen automatisch gemaild.

## Pakket binden

Bouw en test eerst de volledige applicatie voor `linux/amd64`, met vaste tag `duindorp-invoice-links:20261127` en de bestaande bronlabels. De bron moet alle eerdere tekenlinkwijzigingen en migratie 0028 bevatten. Exporteer alleen dat platform met `docker save --platform linux/amd64 duindorp-invoice-links:20261127` en `gzip -n`. De hash in `imageConfigId` komt uit de exacte configbytes in dit archief; zij is onafhankelijk van de Docker image store. Zie ook [de eerste hotfixdocumentatie](local-hotfix.md).

Het manifest gebruikt schema 2. De extra velden leggen de actuele tekenlinkversie vast:

```json
{
  "schemaVersion": 2,
  "sourceSha": "LOKALE_COMMIT_SHA_40_HEX",
  "treeSha": "LOKALE_TREE_SHA_40_HEX",
  "imageConfigId": "sha256:NIEUWE_IMAGE_CONFIG_SHA256_64_HEX",
  "imageArchiveSha256": "NIEUWE_IMAGE_TAR_GZ_SHA256_64_HEX",
  "expectedBaseDigest": "sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a",
  "expectedPreviousImageId": "sha256:ce16a592c03b36804f02c7e172a4d43d0fa27ddbfdd9ae038935e63ff215e5fa",
  "expectedPreviousConfigId": "sha256:b80ab137b1c97d58068779f81606e75679b6f76f064204a8b55decb832ac0b97",
  "configVersion": 5,
  "createdAt": "2026-11-27T17:00:00Z",
  "purpose": "Mollie-betaallink in factuurmail en PDF en factuurmail opnieuw versturen"
}
```

De installer weigert een afwijkende voorganger, een niet-actieve `hotfix-current.json`, een andere werkelijke web-/workerimage of een gewijzigde geregistreerde deployment. Verwijder of herschrijf de bestaande registratie niet om een weigering te omzeilen. Een latere reguliere deployment of een andere handmatige hotfix vraagt een afzonderlijk gecontroleerde nieuwe basis.

De download bevat `deploy-local-hotfix.py`, `manifest.json`, `image.tar.gz`, `checksums.json` en `install-invoice-hotfix.ps1`. `checksums.json` heeft exact de drie installatiebestandsnamen als sleutels, met hun SHA-256 als tekstwaarde. Neem de verwachte hashes en herkomst over uit de gecontroleerde overdracht; een meegeleverd checksumbestand bewijst op zichzelf geen herkomst.

## Windows PowerShell 5.1

Pak het gecontroleerde pakket uit naar bijvoorbeeld `C:\Users\danny\Downloads\duindorp-invoice-hotfix`, met de vijf bestanden direct in die map. Voer uit:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\Downloads\duindorp-invoice-hotfix\install-invoice-hotfix.ps1" -PackageDirectory "$env:USERPROFILE\Downloads\duindorp-invoice-hotfix"
```

De helper controleert alle drie hashes vóór overdracht, gebruikt de bestaande SSH-toegang als `danny@100.123.10.22` en stopt bij iedere fout. SSH en `sudo` kunnen om bestaande inloggegevens vragen. Er worden geen nieuwe credentials aangemaakt en er worden geen SSH-instellingen aangepast. Het pakket wordt in een eigen map geplaatst; de eerdere tekenlinkbestanden blijven beschikbaar.

De vaste serveropdrachten zijn:

```bash
sudo install -d -o root -g root -m 0755 /opt/duindorp-hotfix/20261127-invoice
sudo install -o root -g root -m 0644 \
  /home/danny/duindorp-invoice-hotfix/deploy-local-hotfix.py \
  /home/danny/duindorp-invoice-hotfix/manifest.json \
  /home/danny/duindorp-invoice-hotfix/image.tar.gz \
  /opt/duindorp-hotfix/20261127-invoice/
sudo python3 -I /opt/duindorp-hotfix/20261127-invoice/deploy-local-hotfix.py \
  apply /opt/duindorp-hotfix/20261127-invoice
```

De gedeelde deploymentlock blijft gedurende de handeling vastgehouden. Docker, backup en migraties draaien als `duindorpsv-production`. De bestaande externe backup moet slagen voordat migraties of applicatievervanging beginnen. De image wordt lokaal geladen, de config en alle laaghashes worden gecontroleerd en migratie/provisioning gebruiken `--pull never`; er is geen registry-login. De nieuwe migraties moeten additief en geschikt voor terugkeer naar de tekenlinkversie zijn. Er wordt geen seed of database-reset uitgevoerd.

## Geschiedenis en herstel

Vóór de actieve registratie wordt vervangen, bewaart de installer de exacte oude registratie in `/var/lib/duindorp/production/hotfix-history/<SHA256>.json`. Ook nieuwe toestanden worden daar bewaard voordat `hotfix-current.json` wijzigt. Geschiedenisbestanden worden met `O_EXCL` en modus `0400` aangemaakt, nooit door de installer overschreven en bij hergebruik met hun inhoud vergeleken. De map is alleen voor de applicatiegebruiker toegankelijk. Dit is een create-only geschiedenis met inhoudshashes; een beheerder met voldoende rechten kan bestanden nog steeds verwijderen of wijzigen.

De nieuwe actieve registratie bevat de werkelijke image-ID van de productiedaemon en de vorige web-/workerimages. Zij bevat ook de oorspronkelijke tekenlinkregistratie en haar hash. `current.json`, `previous.json` en `latest-run-id` van de reguliere deployment blijven ongewijzigd. Readiness rapporteert na een geslaagde uitrol de nieuwe werkelijke image-ID.

Bij een fout na de backup herstelt de installer automatisch de tekenlinkimages en de exacte oude actieve registratie, en bewaart de mislukte poging in de geschiedenis. Een mislukte backup vervangt geen applicatie of registratie. Handmatig herstel van een actieve factuurhotfix gebruikt expliciet:

```bash
sudo python3 -I /opt/duindorp-hotfix/20261127-invoice/deploy-local-hotfix.py rollback-followup
```

Dit herstelt één stap: de tekenlinkversie. Een tweede `rollback-followup` weigert zodra die herstelstap al is uitgevoerd. Het controleert zowel geschiedenis als huidige werkelijke images en weigert een latere deployment te overschrijven. De nieuwe additieve migratie blijft staan. De oude tekenlinkinstaller blijft beschikbaar voor een afzonderlijk, bewust herstel naar de oorspronkelijke GitHub-release.

De eerstvolgende reguliere release moet zowel de tekenlink- als factuurwijzigingen bevatten. Zij kan deze handmatige image vervangen; de hotfix vervalst geen reguliere releaseadministratie.
