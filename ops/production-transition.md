# Productie weer laten aansluiten op de reguliere GitHub-release

De tekenlink- en factuurhotfix draaiden als gecontroleerde lokale images. De reguliere GitHub-registratie bleef daarbij bewust op de eerdere release staan. De nieuwe productiehelpers onderscheiden die geregistreerde release van de werkelijke web- en workerimage. Een mislukte reguliere uitrol moet de werkelijke factuurhotfix herstellen, met de bestaande configuratie.

Deze eenmalige installer maakt de helpers gereed voor die overgang. Hij start geen release, backup, migratie, seed, container, herstart of klantmail. Daarna kan de gebruikelijke gecontroleerde productie-workflow een echte nieuwe GitHub-release uitrollen. De installatie zelf wijzigt `current.json`, `previous.json`, `latest-run-id`, configuratiegeneraties en de actieve hotfixregistratie niet.

## De enige toegestane uitgangssituatie

De installer accepteert uitsluitend deze combinatie:

- De geregistreerde versie-5 productierelease is run `45275908688`, bron `dff1b7fbb5247c3837cf7f5d902f55103246bfb5`, digest `sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a`.
- `hotfix-current.json` is de actieve schema-2 factuurhotfix en bindt de exacte bestaande `current.json`- en `latest-run-id`-bytes.
- Web en worker draaien werkelijk de factuurimage `sha256:1e7a29ad325bd996c368e85d00dd56c7ac3489ac535ee4c1ad764d4ee58e8cac`, gebouwd uit bron `8a64cb992df4bb6975d434e3e45c5a350cfa81ee` en tree `30d3aa9d7c23e7022b50e9748e7dc1a100e5c0dd`. De vastgelegde imageconfiguratiehash is `sha256:69bcc387620176f66b8d7d0d9c697b0210446b9fcf0f1f3633948a96dfe012a0`.
- De bestaande globale helpers, productiedeploywrapper, backupentrypoint en Compose-definitie zijn byte voor byte de samenhangende historische generatie uit commit `83dc3fb2e20fd3cdb7c9ebabc4096cd89427bd53`. De vaste SHA-256-waarden staan in de installer. De oude productie-only `release.py` uit die generatie is eerder onafhankelijk herkend bij de hotfixdiagnose.
- De bestaande configuratie, app-identiteit, rootless Docker-socket, privégeschiedenis en werkelijke imageprovenance zijn geldig. Er is geen eerdere runtimeovergang of hersteloverride aanwezig.

Een afwijkende helper wordt geweigerd met een vaste foutcode, plus uitsluitend het vaste bestandspad en de aangetroffen SHA-256. Laat die afwijking beoordelen; de installer kan geen nieuwe hash accepteren via een vlag of invoerbestand. Verwijder geen statebestand en overschrijf geen configuratie om de controle te omzeilen.

## Het kleine helperpakket

Gebruik de samen geteste bronnen uit deze repository. De pakketmap bevat direct deze zeven bestanden: `install-production-transition.py`, `deploy.py`, `release.py`, `deploy_config.py`, `backup.py`, `rollback.py` en `runtime_state.py`. Neem de bijbehorende gecontroleerde overdrachtschecksums over. Er zijn geen images, productiecredentials, configuratie-export of databasebestanden nodig.

De Windows-helper `ops/scripts/install-production-transition.ps1` verzorgt de gecontroleerde overdracht via de bestaande beheerverbinding als `danny` en kopieert de bestanden met `sudo` naar `/opt/duindorp-transition/production-v5`. De beperkte diagnose-SSH kan deze installatie niet uitvoeren. De helper voert eerst `--check` uit; alleen een geslaagde controle gaat door naar `--install`.

Op de server zijn de expliciete opdrachten:

```bash
sudo python3 -I /opt/duindorp-transition/production-v5/install-production-transition.py --check
sudo python3 -I /opt/duindorp-transition/production-v5/install-production-transition.py --install
```

De pakketmap, alle bovenliggende mappen en ieder bronbestand moeten van root zijn en mogen niet schrijfbaar zijn voor groep of overige gebruikers. Symlinks worden geweigerd. `--check` is ook de standaard zonder vlag. De controle maakt geen ontbrekende configuratiegeneratie, directory of deploymentlock aan en verandert geen eigenaar of rechten.

De operator neemt de bestaande gedeelde `deploy.lock` exclusief. Een lopende deployment blokkeert de installatie. Alle daadwerkelijke Docker- en readinesscontroles draaien via een geïsoleerd Python-proces als `duindorpsv-production`; geen Dockeropdracht draait onder root. Er worden geen omgevingswaarden of uitvoer van mislukte kindprocessen getoond.

## Wat de installatie wijzigt

De volledige nieuwe helpergeneratie wordt geschreven naar `/usr/local/libexec/duindorp/production-v5/<SHA256>/`. De hash bindt de exacte bytes van alle helperbestanden. `deploy.py` en `duindorp-deploy-production` in deze generatie zijn identieke kopieën; daardoor blijven imports uit `rollback.py` beschikbaar onder geïsoleerde Python. De manifestregistratie legt iedere bestandschecksum vast. Bestaande generaties worden op inhoud gecontroleerd en nooit herschreven.

Alleen twee bestaande entrypoints verwijzen vervolgens naar die volledige generatie:

- `/usr/local/libexec/duindorp/duindorp-deploy-production` start de nieuwe productiehelper met `/usr/bin/python3 -I`.
- `/etc/duindorp/production/backup.sh` start de backuphelper uit dezelfde generatie met `/usr/bin/python3 -I`.

Globale helpermodules, alle staginghelpers, sudoers, Compose, de productieconfiguratie en releasebestanden blijven behouden. Een normale schrijffout tijdens het vervangen van de entrypoints herstelt beide oorspronkelijke bestanden. Een stroomuitval tussen twee vervangingen kan een gemengde entrypointset achterlaten; de volgende controle weigert die situatie voor beoordeling. De gecontroleerde nieuwe helpergeneratie blijft beschikbaar voor herstel.

Herhalen met exact hetzelfde pakket is vóór de reguliere uitrol een no-op na opnieuw geslaagde controles. Deze installer is geen algemene helperupgrader: een andere pakketgeneratie of een latere productiebasis wordt geweigerd.

## De daaropvolgende reguliere uitrol

Gebruik pas daarna de gebruikelijke productie-workflow met de gecontroleerde main-bron. De nieuwe runtimehelper controleert de actieve hotfix en houdt de werkelijke image/configuratiecombinatie apart van GitHub-releasebewijs. De externe backup moet slagen voordat een runtimeovergang of migratie begint. Alleen een gezonde reguliere image kan de lokale hotfix als vervangen registreren; de inhoudshistorie blijft bewaard. Een mislukte overgang herstelt de werkelijk vooraf actieve lokale image met `--pull never` en bewaart de geregistreerde basis.

Een onderbroken overgang wordt niet automatisch als geslaagd aangenomen. De runtimejournal- en herstelcontroles stoppen vervolgacties totdat de betreffende toestand beoordeeld is. Gebruik de rollbackhelper uit de geïnstalleerde volledige generatie; gebruik geen los gekopieerde oude `rollback.py` die alleen de geregistreerde release kent. De concrete runtimeherstelregels staan naast de implementatie in `runtime_state.py` en de operationele regressietests.

Controleer na de reguliere deployment dat `/health/ready` de echte GitHub-releasedigest meldt, beide containers dezelfde geverifieerde image draaien, de worker gezond is en de hotfixregistratie correct is overgedragen. Provideracceptatie van klantmail is geen bewijs van aflevering in een inbox.
