#requires -Version 5.1
# WFC full cold backup. Run only during a maintenance window.
# This archive is NOT the repository's portable wfc-ops backup format.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = 'D:\WFC Backups'
$repo = Join-Path $env:USERPROFILE 'source\repos\WFC'
$keyFile = Join-Path $env:LOCALAPPDATA 'WFC-AI\AccountEncryption\wfc-account-key'
$secretDir = Join-Path $env:LOCALAPPDATA 'WFC-AI\Secrets'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$backup = Join-Path $root "WFC-Full-$stamp"
$stopOrder = @('wfc-web','wfc-api','wfc-project-assistant-1','wfc-cad-converter-1',
    'routings-preparer-preparer-1','wfc-minio','wfc-postgres')
$startOrder = @('wfc-postgres','wfc-minio','routings-preparer-preparer-1',
    'wfc-cad-converter-1','wfc-project-assistant-1','wfc-api','wfc-web')
$expected = @{
    'wfc-web'='wfc/web'; 'wfc-api'='wfc/api'; 'wfc-project-assistant-1'='wfc/project-assistant'
    'wfc-cad-converter-1'='wfc/cad-converter'; 'routings-preparer-preparer-1'='routings-preparer/preparer'
    'wfc-minio'='wfc/minio'; 'wfc-postgres'='wfc/postgres'
}
$containers = @{}
$images = @{}
$imageManifest = @()
$mountManifest = @()
$configManifest = @()
$warnings = @()
$resume = @()
$maintenance = $false
$lock = $null
$marker = $null
$private = $null
$helper = $null
$scriptPath = $PSCommandPath

function Step([string]$Message) {
    Write-Host "`n========================================" -ForegroundColor Cyan
    Write-Host $Message -ForegroundColor Cyan
    Write-Host '========================================' -ForegroundColor Cyan
}
function Invoke-Docker([string[]]$Arguments) {
    # Native stderr is not itself a failure; Docker's exit code is authoritative.
    $ErrorActionPreference = 'Continue'
    & docker.exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($Arguments[0]) (exit $LASTEXITCODE)" }
}
function Inspect-Container([string]$Id) {
    $raw = Invoke-Docker @('inspect','--type','container',$Id) | Out-String
    $parsed = ConvertFrom-Json -InputObject $raw
    if (@($parsed).Count -ne 1) { throw "Unexpected inspect result: $Id" }
    return $parsed[0]
}
function Image-Id([string]$Reference) {
    $ErrorActionPreference = 'Continue'
    $result = & docker.exe image inspect --format '{{.Id}}' $Reference 2>$null
    if ($LASTEXITCODE -eq 0) { return ([string]$result).Trim() }
    return $null
}
function Write-Json($Value,[string]$Path) {
    ConvertTo-Json -InputObject $Value -Depth 50 | Set-Content -LiteralPath $Path -Encoding UTF8
}
function Assert-Nonempty([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or (Get-Item -LiteralPath $Path).Length -le 0) {
        throw "Missing or empty archive: $Path"
    }
}
function Protect-Directory([string]$Path) {
    # New directory only. Use SID-based grants rather than localized account names.
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $Path /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot restrict access to backup directory.' }
    $acl = Get-Acl -LiteralPath $Path
    if (-not $acl.AreAccessRulesProtected) { throw 'Backup ACL inheritance is still enabled.' }
    $allowed = @($sid,'S-1-5-18','S-1-5-32-544')
    foreach ($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow') {
            $ruleSid = $rule.IdentityReference.Value
            if ($ruleSid -notin $allowed) { throw 'Unexpected principal can access the backup directory.' }
        }
    }
}
function Assert-SameContainer([string]$Name) {
    $current = Inspect-Container $Name
    if ($current.Id -ne $containers[$Name].Id -or $current.Image -ne $containers[$Name].Image) {
        throw "Container identity changed during backup: $Name"
    }
    return $current
}
function Assert-FreeSpace([long]$Minimum) {
    $free = (Get-PSDrive -Name D -PSProvider FileSystem).Free
    if ($null -eq $free -or $free -lt $Minimum) { throw 'Insufficient free space on D:. Free space must exceed the backup safety threshold.' }
}
function Stop-ServiceContainer([string]$Name) {
    $c = Assert-SameContainer $Name
    if (-not $c.State.Running) { throw "Container stopped unexpectedly before backup: $Name" }
    Write-Host "Stopping: $Name" -ForegroundColor Yellow
    Invoke-Docker @('stop','--timeout','120',$c.Id) | Out-Null
    $state = (Inspect-Container $c.Id).State
    Write-Host "ExitCode: $($state.ExitCode)"
    if ($state.Running -or $state.OOMKilled -or $state.ExitCode -notin @(0,130,131,143)) {
        throw "Unexpected or forced stop: $Name (exit $($state.ExitCode))"
    }
    if ($Name -eq 'wfc-postgres' -and $state.ExitCode -ne 0) { throw 'PostgreSQL did not confirm a clean stop.' }
}
function Wait-Ready([string]$Id) {
    $deadline = (Get-Date).AddSeconds(240)
    do {
        $c = Inspect-Container $Id
        if ($c.State.Running -and (-not $c.State.Health -or $c.State.Health.Status -eq 'healthy')) {
            if ($c.State.Health) { return 'healthy' }
            return 'running (no health check)'
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    throw 'Readiness check timed out.'
}
function Assert-NoForeignWriters {
    # Check all running containers, not just the WFC Compose project.
    $sources = @($containers.Values | ForEach-Object { $_.Mounts } | Where-Object {
        $_.Type -in @('volume','bind') -and $_.Destination -notin @('/var/run/docker.sock','/run/docker.sock')
    })
    foreach ($id in @(Invoke-Docker @('ps','-q','--no-trunc'))) {
        if ($id -in @($containers.Values | ForEach-Object { $_.Id })) { continue }
        $other = Inspect-Container $id
        foreach ($m in @($other.Mounts | Where-Object { $_.RW -and $_.Type -in @('volume','bind') })) {
            foreach ($s in $sources) {
                $a = ([string]$m.Source).Replace('\','/').TrimEnd('/')
                $b = ([string]$s.Source).Replace('\','/').TrimEnd('/')
                if (($m.Type -eq 'volume' -and $s.Type -eq 'volume' -and $m.Name -eq $s.Name) -or
                    ($a -and $b -and ($a -eq $b -or $a.StartsWith($b+'/',[StringComparison]::OrdinalIgnoreCase) -or $b.StartsWith($a+'/',[StringComparison]::OrdinalIgnoreCase)))) {
                    throw "Other running container has a potentially overlapping writable mount: $($other.Name)"
                }
            }
        }
    }
}
function Assert-NoDbClients([string]$Id,[string]$User) {
    $sql = "SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid();"
    $count = Invoke-Docker @('exec',$Id,'psql','-X','-w','-U',$User,'-d','postgres','-At','-v','ON_ERROR_STOP=1','-c',$sql)
    if (([string]$count).Trim() -ne '0') { throw 'External PostgreSQL clients remain connected. Close them before running a cold backup.' }
}

try {
    Step 'Preflight: Docker, source and destination'
    if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) { throw 'Docker CLI is missing.' }
    if (-not (Test-Path -LiteralPath $repo -PathType Container)) { throw 'WFC checkout is missing.' }
    if (-not (Test-Path -LiteralPath $keyFile -PathType Leaf)) { throw 'Required account encryption key is missing.' }
    Assert-Nonempty $keyFile
    Assert-FreeSpace 32GB
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    $lock = [IO.File]::Open((Join-Path $root '.wfc-backup.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    Invoke-Docker @('info','--format','{{.ServerVersion}}')
    foreach ($name in $stopOrder) {
        $c = Inspect-Container $name
        $role = "$($c.Config.Labels.'com.docker.compose.project')/$($c.Config.Labels.'com.docker.compose.service')"
        if ($role -ne $expected[$name]) { throw "Unexpected deployment identity: $name ($role)" }
        if (-not $c.State.Running -or $c.State.Paused -or $c.State.Restarting -or ($c.State.Health -and $c.State.Health.Status -ne 'healthy')) {
            throw "Container must be running and healthy before backup: $name"
        }
        $containers[$name] = $c
        Write-Host "Found: $name" -ForegroundColor Green
    }
    Assert-NoForeignWriters
    $backupNormalized = $backup.Replace('\','/').TrimEnd('/')
    foreach ($m in @($containers.Values | ForEach-Object { $_.Mounts } | Where-Object { $_.Type -eq 'bind' })) {
        $source = ([string]$m.Source).Replace('\','/').TrimEnd('/')
        if ($source -match '^/(?:run/desktop/mnt/host|host_mnt|mnt)/([A-Za-z])(?:/(.*))?$') {
            $source = $Matches[1] + ':/' + $Matches[2]
        }
        $source = $source.TrimEnd('/')
        if ($source -and ($backupNormalized -eq $source -or $backupNormalized.StartsWith($source+'/',[StringComparison]::OrdinalIgnoreCase))) {
            throw 'Backup destination is located inside a source bind mount.'
        }
    }
    if (Test-Path -LiteralPath $backup) { throw 'Backup destination already exists.' }
    New-Item -ItemType Directory -Path $backup | Out-Null
    Protect-Directory $backup
    $marker = Join-Path $backup 'INCOMPLETE.txt'
    Set-Content -LiteralPath $marker -Value 'Not a verified complete backup.' -Encoding ASCII
    foreach ($dir in @('configuration','database','images','volumes','containers','configuration\private')) {
        New-Item -ItemType Directory -Path (Join-Path $backup $dir) -Force | Out-Null
    }
    $private = Join-Path $backup 'configuration\private'
    Copy-Item -LiteralPath $scriptPath -Destination (Join-Path $backup 'Backup-Wfc.ps1')
    Write-Host "Backup location: $backup"

    Step 'Saving configuration and protected secrets'
    $config = Join-Path $backup 'configuration'
    $keyHash = (Get-FileHash -LiteralPath $keyFile -Algorithm SHA256).Hash
    Copy-Item -LiteralPath $keyFile -Destination (Join-Path $private 'wfc-account-key')
    if ((Get-FileHash -LiteralPath (Join-Path $private 'wfc-account-key') -Algorithm SHA256).Hash -ne $keyHash) { throw 'Account key copy verification failed.' }
    $configManifest += [pscustomobject]@{Source=$keyFile;Archive='configuration/private/wfc-account-key';Kind='account-encryption-key'}
    foreach ($name in @('openai-api-key','assistant-service-token')) {
        $file = Join-Path $secretDir $name
        if (Test-Path -LiteralPath $file -PathType Leaf) {
            Copy-Item -LiteralPath $file -Destination (Join-Path $private $name)
            $configManifest += [pscustomobject]@{Source=$file;Archive="configuration/private/$name";Kind='secret'}
        }
    }
    $copied = @{}
    $networkNames = @()
    $volumeNames = @()
    foreach ($name in $stopOrder) {
        $c = $containers[$name]
        # Raw inspect includes private environment variables. Never print it.
        Invoke-Docker @('inspect','--type','container',$c.Id) | Set-Content -LiteralPath (Join-Path $config "$name.json") -Encoding UTF8
        $labels = $c.Config.Labels
        $working = [string]$labels.'com.docker.compose.project.working_dir'
        $files = @(([string]$labels.'com.docker.compose.project.config_files' -split ',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if (-not $files.Count) { $warnings += "No Compose files recorded: $name" }
        if ($working -and (Test-Path -LiteralPath (Join-Path $working '.env') -PathType Leaf)) { $files += (Join-Path $working '.env') }
        foreach ($file in $files) {
            if ($copied.ContainsKey($file)) { continue }
            $copied[$file] = $true
            if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { $warnings += "Compose/config file not accessible: $file"; continue }
            $dest = 'configuration/private/{0:D3}-{1}' -f $copied.Count,(Split-Path $file -Leaf)
            Copy-Item -LiteralPath $file -Destination (Join-Path $backup $dest)
            $configManifest += [pscustomobject]@{Source=$file;Archive=$dest;Kind='compose-or-env'}
        }
        if ($c.NetworkSettings.Networks) { $networkNames += @($c.NetworkSettings.Networks.PSObject.Properties.Name) }
        $volumeNames += @($c.Mounts | Where-Object { $_.Type -eq 'volume' } | ForEach-Object { $_.Name })
        if ($name -in @('wfc-api','wfc-project-assistant-1')) {
            $setting = @($c.Config.Env | Where-Object { $_ -like 'WFC_ACCOUNT_KEY_FILE=*' } | Select-Object -First 1)
            $target = '/run/secrets/wfc-account-key'
            if ($setting.Count) { $target = $setting[0].Substring('WFC_ACCOUNT_KEY_FILE='.Length) }
            $mount = @($c.Mounts | Where-Object { $_.Destination -eq $target })
            if ($mount.Count -eq 1) {
                $hashOutput = Invoke-Docker @('exec',$c.Id,'sha256sum',$target)
                $mountedHash = (([string]$hashOutput).Trim() -split '\s+')[0]
                if ($mountedHash -ne $keyHash) { throw "Mounted account encryption key differs from the host key: $name" }
                Write-Host "Account key verified: $name" -ForegroundColor Green
            } elseif ($setting.Count) { throw "Configured account key is not mounted: $name" }
            else { $warnings += "Account key mount not detected: $name (host key still archived)" }
        }
    }
    Write-Json @($configManifest) (Join-Path $config 'source-files.json')
    $i=0
    foreach ($name in @($networkNames | Sort-Object -Unique)) {
        $i++
        Invoke-Docker @('network','inspect',$name) | Set-Content -LiteralPath (Join-Path $config "network-$i.json") -Encoding UTF8
    }
    $i=0
    foreach ($name in @($volumeNames | Sort-Object -Unique)) {
        $i++
        Invoke-Docker @('volume','inspect',$name) | Set-Content -LiteralPath (Join-Path $config "volume-$i.json") -Encoding UTF8
    }
    if (Get-Command git.exe -ErrorAction SilentlyContinue) {
        & git.exe -C $repo rev-parse HEAD | Set-Content -LiteralPath (Join-Path $config 'git-head.txt') -Encoding UTF8
        if ($LASTEXITCODE -ne 0) { $warnings += 'Could not identify source Git revision.' }
    }

    Step 'Saving exact Docker images or recovery images'
    foreach ($name in $stopOrder) {
        $c = Assert-SameContainer $name
        $original = $c.Image
        $reference = $c.Config.Image
        $recovered = $false
        if ((Image-Id $reference) -ne $original -or $reference -match '^(sha256:)?[0-9a-f]{12,64}$') {
            if ((Image-Id $original) -eq $original) {
                $reference = "wfc-backup/${name}:$stamp".ToLowerInvariant()
                Invoke-Docker @('image','tag',$original,$reference)
            }
            else {
                $reference = "wfc-recovery/${name}:$stamp".ToLowerInvariant()
                Write-Host "Creating recovery image: $name" -ForegroundColor Yellow
                Invoke-Docker @('commit',$c.Id,$reference) | Out-Null
                $recovered = $true
            }
        }
        $savedId = Image-Id $reference
        if (-not $savedId -or (-not $recovered -and $savedId -ne $original)) { throw "Image identity verification failed: $name" }
        $file = Join-Path $backup "images\$name.tar"
        Invoke-Docker @('image','save','-o',$file,$reference)
        Assert-Nonempty $file
        if ((Image-Id $reference) -ne $savedId) { throw "Image reference changed during save: $name" }
        $images[$name] = $savedId
        $imageManifest += [pscustomobject]@{Container=$name;OriginalTag=$c.Config.Image;OriginalImageId=$original;BackupReference=$reference;BackupImageId=$savedId;Recovered=$recovered;Archive="images/$name.tar"}
        Write-Host "Image backup OK: $name" -ForegroundColor Green
    }
    Write-Json @($imageManifest) (Join-Path $config 'images.json')

    Step 'Preflight: backup helper and writable destination'
    $helper = $images['wfc-postgres']
    Invoke-Docker @('run','--rm','--network','none','--entrypoint','tar',$helper,'--version') | Out-Null
    Invoke-Docker @('run','--rm','--network','none','--entrypoint','gzip',$helper,'--version') | Out-Null
    Invoke-Docker @('run','--rm','--network','none','--user','0:0','--mount',"type=bind,source=$backup,target=/__wfc_backup",'--entrypoint','sh',$helper,'-c','test -w /__wfc_backup')
    # Check every mount can be seen by the helper BEFORE stopping production.
    foreach ($name in $stopOrder) {
        $c = Assert-SameContainer $name
        foreach ($m in @($c.Mounts | Where-Object { $null -ne $_ })) {
            if ($m.Type -eq 'tmpfs' -or $m.Destination -in @('/var/run/docker.sock','/run/docker.sock')) { continue }
            if ($m.Type -notin @('bind','volume') -or -not $m.Destination -or $m.Destination -eq '/' -or $m.Destination -eq '/__wfc_backup' -or $m.Destination.StartsWith('/__wfc_backup/')) { throw "Unsupported mount: $name" }
            Invoke-Docker @('run','--rm','--network','none','--user','0:0','--volumes-from',"$($c.Id):ro",'--entrypoint','test',$helper,'-e',$m.Destination)
        }
    }
    # The last backup was 16.75 GiB; these floors are not exact size estimates.
    Assert-FreeSpace 24GB
    Assert-NoForeignWriters
    foreach ($name in $stopOrder) {
        $c = Assert-SameContainer $name
        if (-not $c.State.Running -or $c.State.Paused -or $c.State.Restarting -or ($c.State.Health -and $c.State.Health.Status -ne 'healthy')) { throw "Service state changed: $name" }
    }
    $postgres = $containers['wfc-postgres']
    $pgUser = 'postgres'
    $pgSetting = @($postgres.Config.Env | Where-Object { $_ -like 'POSTGRES_USER=*' } | Select-Object -First 1)
    if ($pgSetting.Count) { $pgUser = $pgSetting[0].Substring('POSTGRES_USER='.Length) }
    if ($pgUser -notmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]*$') { throw 'Unsupported PostgreSQL user name.' }
    Invoke-Docker @('exec',$postgres.Id,'psql','-X','-w','-U',$pgUser,'-d','postgres','-At','-c','SELECT 1;') | Out-Null

    try {
        $maintenance = $true
        Step 'Stopping application services and MinIO'
        foreach ($name in $stopOrder[0..5]) { Stop-ServiceContainer $name }
        Assert-NoForeignWriters
        Assert-NoDbClients $postgres.Id $pgUser

        Step 'PostgreSQL logical backup'
        # Redirect native stdout straight to disk; no PowerShell text transcoding
        # and no multi-gigabyte temporary dump inside the Docker VM.
        $sqlPath = Join-Path $backup 'database\postgres-all.sql'
        $errPath = Join-Path $private 'pg_dumpall.stderr.txt'
        $dockerPath = (Get-Command docker.exe).Source
        $process = Start-Process -FilePath $dockerPath -ArgumentList @('exec',$postgres.Id,'pg_dumpall','-w','-U',$pgUser) -NoNewWindow -Wait -PassThru -RedirectStandardOutput $sqlPath -RedirectStandardError $errPath
        if ($process.ExitCode -ne 0) { throw 'pg_dumpall failed. See the protected stderr file.' }
        Assert-Nonempty $sqlPath
        $end = Get-Content -LiteralPath $sqlPath -Tail 30
        if (-not ($end -match 'PostgreSQL database cluster dump complete')) { throw 'PostgreSQL dump completion marker not found.' }
        Assert-NoDbClients $postgres.Id $pgUser
        Stop-ServiceContainer 'wfc-postgres'
        Assert-NoForeignWriters

        Step 'Backing up persistent volumes and bind mounts'
        foreach ($name in $stopOrder) {
            $c = Assert-SameContainer $name
            if ($c.State.Running) { throw "Container restarted during backup: $name" }
            $i=0
            foreach ($m in @($c.Mounts | Where-Object { $null -ne $_ })) {
                if ($m.Type -eq 'tmpfs' -or $m.Destination -in @('/var/run/docker.sock','/run/docker.sock')) { continue }
                $i++
                $archive = "$name-mount-$i.tar.gz"
                $relative = $m.Destination.TrimStart('/')
                Write-Host "Backing up $name : $($m.Destination)"
                Invoke-Docker @('run','--rm','--network','none','--user','0:0','--volumes-from',"$($c.Id):ro",'--mount',"type=bind,source=$backup,target=/__wfc_backup",'--entrypoint','tar',$helper,'--numeric-owner','-czf',"/__wfc_backup/volumes/$archive",'-C','/','--',$relative)
                Assert-Nonempty (Join-Path $backup "volumes\$archive")
                $mountManifest += [pscustomobject]@{Container=$name;Type=$m.Type;VolumeName=$m.Name;Source=$m.Source;Destination=$m.Destination;ReadWrite=$m.RW;Archive=$archive}
            }
        }
        Write-Json @($mountManifest) (Join-Path $config 'mounts.json')

        Step 'Exporting all seven container filesystems'
        foreach ($name in $stopOrder) {
            $c = Assert-SameContainer $name
            if ($c.State.Running) { throw "Container restarted during backup: $name" }
            $file = Join-Path $backup "containers\$name.tar"
            Invoke-Docker @('export','-o',$file,$c.Id)
            Assert-Nonempty $file
        }
        Assert-NoForeignWriters
        foreach ($name in $stopOrder) {
            if ((Assert-SameContainer $name).State.Running) { throw "Container restarted during backup: $name" }
        }
        if ((Get-FileHash -LiteralPath $keyFile -Algorithm SHA256).Hash -ne $keyHash) { throw 'Account encryption key changed during backup.' }
    } finally {
        if ($maintenance) {
            Step 'Restoring original running services'
            # All seven were confirmed running during preflight. Never recreate.
            foreach ($name in $startOrder) {
                try {
                    $c = Assert-SameContainer $name
                    if (-not $c.State.Running) { Invoke-Docker @('start',$c.Id) | Out-Null }
                    $status = Wait-Ready $c.Id
                    $resume += [pscustomobject]@{Container=$name;Status=$status;OK=$true}
                    Write-Host "$name : $status" -ForegroundColor Green
                } catch {
                    $resume += [pscustomobject]@{Container=$name;Status='restart or readiness failed';OK=$false}
                    Write-Warning "Restart/readiness failed: $name. Check Docker immediately."
                }
            }
            Write-Json @($resume) (Join-Path $config 'resume.json')
        }
    }
    if (@($resume | Where-Object { -not $_.OK }).Count -gt 0 -or $resume.Count -ne 7) { throw 'Not all source services passed their readiness check.' }

    Step 'Verifying archives and SHA256 checksums'
    foreach ($m in $mountManifest) {
        Invoke-Docker @('run','--rm','--network','none','--mount',"type=bind,source=$backup,target=/__wfc_backup,readonly",'--entrypoint','gzip',$helper,'-t',"/__wfc_backup/volumes/$($m.Archive)")
    }
    if ($warnings.Count) { $warnings | Set-Content -LiteralPath (Join-Path $backup 'WARNINGS.txt') -Encoding UTF8 }
    $files = @(Get-ChildItem -LiteralPath $backup -File -Recurse -Force | Where-Object { $_.FullName -ne $marker })
    $checksums = @($files | ForEach-Object {
        [pscustomobject]@{File=$_.FullName.Substring($backup.Length+1);Size=$_.Length;SHA256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}
    })
    $checksums | Export-Csv -LiteralPath (Join-Path $backup 'checksums.csv') -NoTypeInformation -Encoding UTF8
    foreach ($name in $stopOrder) {
        $c = Assert-SameContainer $name
        if (-not $c.State.Running -or ($c.State.Health -and $c.State.Health.Status -ne 'healthy')) { throw "Service no longer ready: $name" }
    }
    if ($warnings.Count) {
        Set-Content -LiteralPath (Join-Path $backup 'BACKUP_WITH_WARNINGS.txt') -Value 'Review WARNINGS.txt. Restore not tested.' -Encoding UTF8
        Step 'BACKUP COMPLETED WITH WARNINGS'
    } else {
        Set-Content -LiteralPath (Join-Path $backup 'BACKUP_COMPLETED.txt') -Value "Backup completed: $(Get-Date -Format o). Restore not tested." -Encoding UTF8
        Step 'BACKUP COMPLETED'
    }
    Remove-Item -LiteralPath $marker -Force
    Write-Host "Backup location: $backup" -ForegroundColor Green
    try { Invoke-Docker @('ps','--format','table {{.Names}}\t{{.Status}}') } catch { Write-Warning 'Final Docker status display failed; see configuration/resume.json.' }
} catch {
    Write-Warning 'BACKUP FAILED. Do not treat incomplete output as a recoverable backup.'
    if ($marker -and (Test-Path -LiteralPath $marker)) { Write-Warning "Incomplete backup: $backup" }
    if ($maintenance) { Write-Warning 'Check configuration/resume.json and docker ps -a. The restart block attempted to restore every service.' }
    throw
} finally {
    if ($lock) { $lock.Dispose() }
}
