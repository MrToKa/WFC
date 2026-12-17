# Requires a trusted, owner-controlled backup and a private destination outside the checkout.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Backup,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$PgBin,
    [ValidateRange(49152,65535)][int]$Port = 61743
)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $Backup).Path
$bin = (Resolve-Path -LiteralPath $PgBin).Path
if (Test-Path -LiteralPath $Destination) { throw 'Choose a new private destination.' }
$manifest = Get-Content -Raw -LiteralPath (Join-Path $source 'BACKUP-VERIFIED.json') | ConvertFrom-Json
$archives = @('database.dump','minio.tar','model-imports.tar','pathfinder.tar')
foreach ($name in $archives) {
    $record = @($manifest.files | Where-Object file -EQ $name)
    $path = Join-Path $source $name
    if ($record.Count -ne 1 -or (Get-Item -LiteralPath $path).Length -ne $record[0].bytes -or
        (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $record[0].sha256) {
        throw "Archive verification failed for $name"
    }
}
$root = (New-Item -ItemType Directory -Path $Destination).FullName
foreach ($name in $archives[1..3]) {
    $path = Join-Path $source $name
    $items = @(tar -tf $path)
    if ($LASTEXITCODE -or ($items -match '(^/|^\.\./|/\.\./|[:\\])')) { throw "Invalid archive $name" }
    $folder = (New-Item -ItemType Directory -Path (Join-Path $root ([IO.Path]::GetFileNameWithoutExtension($name)))).FullName
    tar -xf $path -C $folder
    if ($LASTEXITCODE) { throw "Extraction failed for $name" }
    $expected = @($items | Where-Object { $_ -notin @('.', './') }).Count
    if ((Get-ChildItem -LiteralPath $folder -Recurse -Force | Measure-Object).Count -ne $expected) {
        throw "Entry count mismatch for $name"
    }
}
$key = Join-Path $root 'key'
[IO.File]::WriteAllText($key, [guid]::NewGuid().ToString('N'))
$data = Join-Path $root 'pgdata'
& (Join-Path $bin 'initdb.exe') -D $data -U p14 --auth=scram-sha-256 --locale=C --encoding=UTF8 "--pwfile=$key"
if ($LASTEXITCODE) { throw 'initdb failed' }
& (Join-Path $bin 'pg_ctl.exe') -D $data -l (Join-Path $root 'pg.log') -o "-h 127.0.0.1 -p $Port -c log_min_error_statement=panic" -w start
if ($LASTEXITCODE) { throw 'Private server failed to start' }
$prior = $env:PGPASSWORD
try {
    $env:PGPASSWORD = [IO.File]::ReadAllText($key)
    & (Join-Path $bin 'pg_restore.exe') -h 127.0.0.1 -p $Port -U p14 -O -x -j 3 -d postgres --exit-on-error (Join-Path $source 'database.dump')
    if ($LASTEXITCODE) { throw 'Restore failed' }
    Write-Output "Restored a private copy on 127.0.0.1 port $Port. Stop this copy with pg_ctl -D `"$data`" -m fast -w stop after testing."
} catch {
    & (Join-Path $bin 'pg_ctl.exe') -D $data -m fast -w stop
    throw
} finally {
    $env:PGPASSWORD = $prior
}
