#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string] $PackageDirectory = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($PackageDirectory)) {
    $scriptFile = $MyInvocation.MyCommand.Path
    if ([string]::IsNullOrWhiteSpace($scriptFile)) {
        throw 'Geef de uitgepakte pakketmap op met -PackageDirectory.'
    }
    $PackageDirectory = [System.IO.Path]::GetDirectoryName($scriptFile)
}
$package = Get-Item -LiteralPath $PackageDirectory -ErrorAction Stop
if (-not $package.PSIsContainer) {
    throw 'PackageDirectory moet de uitgepakte pakketmap zijn.'
}
$fileNames = @('install-production-transition.py', 'deploy.py', 'release.py', 'deploy_config.py', 'backup.py', 'rollback.py', 'runtime_state.py')
$checksums = Get-Content -LiteralPath (Join-Path $package.FullName 'checksums.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$checksumNames = @($checksums.PSObject.Properties.Name)
if ($checksumNames.Count -ne $fileNames.Count -or
    @($checksumNames | Where-Object { $fileNames -cnotcontains $_ }).Count -ne 0) {
    throw 'checksums.json moet precies de zeven helperbestanden met hun SHA-256 bevatten.'
}
$files = @()
foreach ($name in $fileNames) {
    $expected = $checksums.PSObject.Properties[$name].Value
    if ($expected -isnot [string] -or $expected -notmatch '\A[0-9a-fA-F]{64}\z') {
        throw "Ongeldige SHA-256 voor $name."
    }
    $file = Get-Item -LiteralPath (Join-Path $package.FullName $name) -ErrorAction Stop
    if ($file.PSIsContainer -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $expected) {
        throw "Bestandscontrole mislukt voor $name. Er is niets verstuurd."
    }
    $files += $file.FullName
}
$ssh = (Get-Command -Name ssh -CommandType Application -ErrorAction Stop).Source
$scp = (Get-Command -Name scp -CommandType Application -ErrorAction Stop).Source
Write-Host 'Alle zeven SHA-256-controles geslaagd. De deployhelpers worden overgezet.'
& $ssh 'danny@100.123.10.22' 'umask 077 && mkdir -p -- /home/danny/duindorp-production-transition'
if ($LASTEXITCODE -ne 0) { throw "SSH-voorbereiding mislukt (exitcode $LASTEXITCODE)." }
& $scp @files 'danny@100.123.10.22:/home/danny/duindorp-production-transition/'
if ($LASTEXITCODE -ne 0) { throw "Overdracht mislukt (exitcode $LASTEXITCODE). De installatie is niet gestart." }

# These fixed paths contain only the reviewed helper package, without credentials.
$installCommand = 'sudo install -d -o root -g root -m 0755 /opt/duindorp-transition/production-v5 && sudo install -o root -g root -m 0644 /home/danny/duindorp-production-transition/install-production-transition.py /home/danny/duindorp-production-transition/deploy.py /home/danny/duindorp-production-transition/release.py /home/danny/duindorp-production-transition/deploy_config.py /home/danny/duindorp-production-transition/backup.py /home/danny/duindorp-production-transition/rollback.py /home/danny/duindorp-production-transition/runtime_state.py /opt/duindorp-transition/production-v5/ && sudo python3 -I /opt/duindorp-transition/production-v5/install-production-transition.py --check && sudo python3 -I /opt/duindorp-transition/production-v5/install-production-transition.py --install'
& $ssh '-t' 'danny@100.123.10.22' $installCommand
if ($LASTEXITCODE -ne 0) {
    throw "Helperinstallatie is niet bevestigd (exitcode $LASTEXITCODE). Bewaar de veilige servermelding voor onderzoek."
}
Write-Host 'De productiehelpers zijn gecontroleerd en geinstalleerd. De huidige website en releaseadministratie zijn behouden.'
