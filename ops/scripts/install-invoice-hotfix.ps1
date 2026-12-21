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
$fileNames = @('deploy-local-hotfix.py', 'manifest.json', 'image.tar.gz')
$checksumsPath = Join-Path -Path $package.FullName -ChildPath 'checksums.json'
$checksums = Get-Content -LiteralPath $checksumsPath -Raw -Encoding UTF8 | ConvertFrom-Json
$checksumNames = @($checksums.PSObject.Properties.Name)
if ($checksumNames.Count -ne $fileNames.Count -or
    @($checksumNames | Where-Object { $fileNames -cnotcontains $_ }).Count -ne 0) {
    throw 'checksums.json moet precies de drie pakketbestanden met hun SHA-256 bevatten.'
}

$files = @()
foreach ($name in $fileNames) {
    $expected = $checksums.PSObject.Properties[$name].Value
    if ($expected -isnot [string] -or $expected -notmatch '\A[0-9a-fA-F]{64}\z') {
        throw "Ongeldige SHA-256 in checksums.json voor $name."
    }
    $file = Get-Item -LiteralPath (Join-Path -Path $package.FullName -ChildPath $name) -ErrorAction Stop
    if ($file.PSIsContainer) {
        throw "Pakketbestand ontbreekt: $name."
    }
    if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $expected) {
        throw "SHA-256 komt niet overeen voor $name. Er is niets verstuurd."
    }
    $files += $file.FullName
}

$ssh = (Get-Command -Name ssh -CommandType Application -ErrorAction Stop).Source
$scp = (Get-Command -Name scp -CommandType Application -ErrorAction Stop).Source
Write-Host 'Alle drie SHA-256-controles geslaagd. Het factuurpakket wordt overgezet.'

& $ssh 'danny@100.123.10.22' 'umask 077 && mkdir -p -- /home/danny/duindorp-invoice-hotfix'
if ($LASTEXITCODE -ne 0) {
    throw "SSH kon de pakketmap niet voorbereiden (exitcode $LASTEXITCODE)."
}

& $scp @files 'danny@100.123.10.22:/home/danny/duindorp-invoice-hotfix/'
if ($LASTEXITCODE -ne 0) {
    throw "Pakketoverdracht mislukt (exitcode $LASTEXITCODE). De hotfix is niet gestart."
}

# Fixed remote command; the signing package and installed helpers stay intact.
$installCommand = 'sudo install -d -o root -g root -m 0755 /opt/duindorp-hotfix/20261127-invoice && sudo install -o root -g root -m 0644 /home/danny/duindorp-invoice-hotfix/deploy-local-hotfix.py /home/danny/duindorp-invoice-hotfix/manifest.json /home/danny/duindorp-invoice-hotfix/image.tar.gz /opt/duindorp-hotfix/20261127-invoice/ && sudo python3 -I /opt/duindorp-hotfix/20261127-invoice/deploy-local-hotfix.py apply /opt/duindorp-hotfix/20261127-invoice'
& $ssh '-t' 'danny@100.123.10.22' $installCommand
if ($LASTEXITCODE -ne 0) {
    throw "Installatie is niet bevestigd (exitcode $LASTEXITCODE). Bewaar de servermelding voor onderzoek."
}

Write-Host 'De server heeft de factuurhotfix geinstalleerd en de readiness-controle afgerond.'
