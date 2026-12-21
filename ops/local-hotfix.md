# Eenmalige lokale hotfix zonder GitHub

Deze operatorroute is bedoeld voor het geteste sponsortekenlinkpakket van november 2026. Zij gebruikt de bestaande rootless productie-Docker en beschermde configuratie, zonder GitHub API, registry-login, SSH-wijzigingen of wijzigingen aan de vertrouwde deployhelpers. De beperkte diagnose-SSH op poort 2222 kan dit pakket niet installeren of uitvoeren. Gebruik de bestaande beheerverbinding als `danny`, met `sudo`.

Het pakket weigert installatie zodra de geregistreerde of werkelijk draaiende basis afwijkt van `sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a`. Een checksum controleert bestandsintegriteit; hij vervangt geen controle van de herkomst van het pakket. Neem de verwachte checksums over uit de gecontroleerde overdracht.

## Pakket maken op de ontwikkelmachine

Rond de bronwijzigingen, lokale tests en imagebuild af vóór overdracht. Een lokale Git-commit is toegestaan; push, PR en GitHub-workflow zijn voor deze route niet nodig. Bouw voor `linux/amd64` met de bestaande Dockerfile, vaste lokale tag `duindorp-sponsor-signing:20261127` en labels `org.opencontainers.image.revision=SOURCE_SHA` en `nl.duindorpsv.source-tree=TREE_SHA`. De Dockerfile bevat al het bronrepositorylabel. De SHA's moeten verwijzen naar de werkelijk gebouwde lokale bron.

De serverinstallatie gebruikt uitsluitend deze vaste bestanden:

- `deploy-local-hotfix.py`: de gecontroleerde versie uit `ops/scripts/`.
- `image.tar.gz`: `docker save --platform linux/amd64 duindorp-sponsor-signing:20261127`, gecomprimeerd met `gzip -n`. Het archief bevat precies één imagebinding in zijn `manifest.json`, met alleen deze vaste tag.
- `manifest.json`: onderstaande metadata met de echte bron-SHA's en de SHA-256 van de exacte imageconfiguratiebytes in het archief.

```json
{
  "schemaVersion": 1,
  "sourceSha": "LOKALE_COMMIT_SHA_40_HEX",
  "treeSha": "LOKALE_TREE_SHA_40_HEX",
  "imageConfigId": "sha256:IMAGE_CONFIG_SHA256_64_HEX",
  "imageArchiveSha256": "SHA256_VAN_IMAGE_TAR_GZ_64_HEX",
  "expectedBaseDigest": "sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a",
  "configVersion": 5,
  "createdAt": "2026-11-27T15:00:00Z",
  "purpose": "Directe sponsortekenlink zonder portaalinlog"
}
```

`imageConfigId` is de SHA-256 van de exacte configbytes waarnaar `manifest.json` in het Docker-save-archief verwijst, met voorvoegsel `sha256:`. De config staat als `<hash>.json` of `blobs/sha256/<hash>` in het archief. Neem hiervoor niet blind `.Id` uit `docker image inspect`: een klassieke Docker-daemon gebruikt daar de configuratiehash, terwijl een containerd-daemon een platformmanifest- of indexdigest kan tonen. Het is geen nagebootst GitHub-releasebewijs. `imageArchiveSha256` is de SHA-256 van de uiteindelijke gecomprimeerde bytes. Het pakket bevat geen productieconfiguratie, sleutels, database-export of persoonsgegevens.

De installer controleert de configbyteshash, bronlabels, platform en vaste tagbinding vóór `docker load`. Docker-save-archieven met aanvullende OCI-metadata zijn toegestaan; een OCI-only-archief zonder de vereiste Docker-save-binding wordt geweigerd. Na het laden vergelijkt hij de werkelijke tag met de gebonden runtimeconfiguratie en alle RootFS-laaghashes. Lege standaardvelden die oudere Docker-versies toevoegen tellen hierbij als dezelfde configuratie. Daarna gebruikt hij het werkelijke immutable image-ID van de productiedaemon voor `APP_IMAGE` en `RELEASE_DIGEST`.

Bewaar de lokale testresultaten, image-ID, bron-SHA/tree en checksums van alle drie bestanden bij de overdracht. De invoerroute accepteert geen opdrachten uit het manifest en pakt het imagearchief niet als hostbestanden uit.

De downloadbundel bevat daarnaast `install-local-hotfix.ps1` uit `ops/scripts/` en een `checksums.json` met precies de drie bestandsnamen als sleutels en hun SHA-256 als tekstwaarde. Genereer dit bestand pas nadat de drie installatiebestanden definitief zijn. De PowerShell-helper vergelijkt alle drie lokale bestanden met die waarden voordat hij iets verstuurt. Een meegeleverd checksumbestand bewijst op zichzelf niet wie het pakket heeft gemaakt; controleer de download en de verwachte checksums via de oorspronkelijke, gecontroleerde overdracht.

## Installeren vanuit Windows PowerShell 5.1

Download de gecontroleerde zipbundel en pak die uit, bijvoorbeeld naar `C:\Users\danny\Downloads\duindorp-signing-hotfix`. In die map staan de vijf bestanden direct naast elkaar. Open Windows PowerShell en voer uit:

```powershell
Set-Location "$env:USERPROFILE\Downloads\duindorp-signing-hotfix"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install-local-hotfix.ps1
```

`Bypass` geldt alleen voor dit PowerShell-proces; de blijvende Windows-instelling wordt niet aangepast. Het script gebruikt je bestaande Windows OpenSSH-toegang als `danny@100.123.10.22`, zet de drie gecontroleerde bestanden over en start de onderstaande vaste `sudo`-installatie. SSH kan om bevestiging van de host of om je bestaande inloggegevens vragen; `sudo` kan op de server om je wachtwoord vragen. Het script vraagt geen nieuwe sleutels en wijzigt geen SSH-toegang. Iedere mislukte SSH-, SCP- of installatiestap stopt met een foutmelding. Een ontbrekende succesmelding betekent dat installatie niet is bevestigd; bewaar dan de serveruitvoer.

Als het script buiten de uitgepakte pakketmap staat, geef de map expliciet mee: `-PackageDirectory 'C:\pad\naar\duindorp-signing-hotfix'`.

## Installeren op de productiehost

Kopieer het gecontroleerde pakket via je bestaande beheerverbinding naar `/home/danny/duindorp-signing-hotfix`. Controleer de checksums. Maak daarna een rootbeheerde, voor de applicatie leesbare pakketmap:

```bash
sudo install -d -o root -g root -m 0755 /opt/duindorp-hotfix/20261127-signing
sudo install -o root -g root -m 0644 \
  /home/danny/duindorp-signing-hotfix/deploy-local-hotfix.py \
  /home/danny/duindorp-signing-hotfix/manifest.json \
  /home/danny/duindorp-signing-hotfix/image.tar.gz \
  /opt/duindorp-hotfix/20261127-signing/
sudo python3 -I /opt/duindorp-hotfix/20261127-signing/deploy-local-hotfix.py \
  apply /opt/duindorp-hotfix/20261127-signing
```

Het script controleert de eigenaar en rechten van de pakketmap en alle bovenliggende mappen; symlinks en schrijfbare groeps-/publieke paden worden geweigerd. Het neemt dezelfde `deploy.lock` als de reguliere deployment en stopt als een andere deployment bezig is. De operator houdt de lock vast; alle image-, backup-, migratie- en applicatieopdrachten draaien als `duindorpsv-production`, nooit via gedeelde/root-Docker.

De volgorde is: geregistreerde én daadwerkelijke web-/workerbasis controleren; archiefhash en gebonden config controleren; lokaal image laden; werkelijke runtimeconfiguratie en laaghashes controleren; aanwezigheid van het bestaande lokale backupimage controleren; bestaande externe `backup.sh` uitvoeren; vorige werkelijke images en geregistreerde toestand apart bewaren; normale migratie en provisioning uitvoeren; web en worker met het werkelijke geladen image-ID starten; readiness en beide image-ID's controleren. Applicatieopdrachten gebruiken `--pull never`. Een ontbrekend backupimage of mislukte backup stopt vóór migraties en vervangt de draaiende apps niet.

Controleer vóór gebruik dat de nieuwe migratie uitsluitend additief en compatibel met de vorige applicatie is. Het script gebruikt de bestaande migratie-/provisioningrunner en configuratiegeneratie; het reset geen database en draait geen seed. De bestaande backup bewaart database, media en configuratie volgens `rollback-and-restore.md`.

## Bewijs en herstel

De afzonderlijke registratie staat als privébestand op `/var/lib/duindorp/production/hotfix-current.json`. Zij bevat het pakketmanifest met de overdraagbare `imageConfigId`, de werkelijke `loadedImageId` van de productiedaemon, de vorige werkelijke image-ID's en releasewaarden, de oorspronkelijke geregistreerde release/configuratieverwijzing en de oorspronkelijke `current.json`/`latest-run-id`-bytes. Overige containeromgevingsvariabelen worden niet opgeslagen of getoond. `current.json`, `previous.json`, `latest-run-id`, bestaande SSH-beperkingen en GitHub-bewijs blijven ongewijzigd.

De publieke `/health/ready` rapporteert na installatie het nieuwe lokale image-ID als `release`. De normale diagnose-SSH toont de nieuwe web-/workerprocessen voor zover de bestaande helper dat ondersteunt; de huidige helper toont alleen de worker. Controleer daarnaast de nieuwe tekenlink met een fictieve overeenkomst in een lokale testomgeving. Een productiecontrole of verzending naar een echte ontvanger is een afzonderlijke handeling.

Bij een fout na de backup probeert het script automatisch de eerdere werkelijke images en releasewaarden te herstellen. De additieve migratie blijft staan. Als automatische rollback faalt, blijft de afzonderlijke toestand beschikbaar; voer herstel via dezelfde beheerverbinding uit:

```bash
sudo python3 -I /opt/duindorp-hotfix/20261127-signing/deploy-local-hotfix.py rollback
```

Herstel weigert zodra de geregistreerde deployment of een aanwezig werkelijk image inmiddels door een andere deployment is vervangen. Ontbrekende containers door een onderbroken hotfix kunnen wel uit de bekende vorige image worden hersteld. Er worden geen down-migraties, imageverwijderingen, volumeverwijderingen of algemene Docker-opruimingen uitgevoerd. Een bestaande `hotfix-current.json` blokkeert herhaald installeren; bewaar deze registratie voor audit en beoordeel een volgende ingreep afzonderlijk.

De afzonderlijk gecontroleerde factuurhotfix gebruikt [de opvolgprocedure](local-invoice-hotfix.md). Die bewaart de actieve tekenlinkregistratie en images als directe terugvalversie; zij verwijdert de bestaande registratie niet.

**De eerstvolgende reguliere GitHub-deployment moet de hotfixbron én de nieuwe migratie bevatten.** Een latere reguliere deployment kan de handmatige image vervangen; de hotfix heeft de bestaande GitHub-releaseadministratie bewust niet vervalst. Neem deze registratie mee in die overdracht en controleer daarna opnieuw het werkelijk draaiende image en de tekenflow.
