#Requires -Version 5.1
param([string]$Branch = 'Equipment')
$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$stamp = [Guid]::NewGuid().ToString('N').Substring(0,12)
$source = Join-Path ([IO.Path]::GetTempPath()) "wfc-update-$stamp"
$config = @{ services = @{}; networks = @{}; volumes = @{} }
$previous = @{}
$names = @('wfc-api','wfc-web')

function Invoke-UpdateCommand($Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE." }
}

function Invoke-UpdateCompose([string[]]$Arguments) {
    ($config | ConvertTo-Json -Depth 40).Replace('$','$$') |
        docker compose -p wfc-restore -f - @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Compose failed with exit code $LASTEXITCODE." }
}

Invoke-UpdateCommand git @('-C',$repository,'check-ref-format','--branch',$Branch)
Invoke-UpdateCommand git @('-C',$repository,'fetch','origin',"refs/heads/$Branch")
$revision = Invoke-UpdateCommand git @('-C',$repository,'rev-parse','FETCH_HEAD')
Invoke-UpdateCommand git @('-C',$repository,'worktree','add','--detach',$source,$revision)
try {
    if (-not (Test-Path (Join-Path $source 'src/pages/ProjectDetails/EquipmentDashboard.tsx'))) {
        throw "origin/$Branch does not contain EquipmentDashboard.tsx."
    }
    $images = @{
        'wfc-api' = "wfc-local/api:equipment-$stamp"
        'wfc-web' = "wfc-local/web:equipment-$stamp"
    }
    Invoke-UpdateCommand docker @('build','--target','api-runtime','-t',$images['wfc-api'],$source)
    Invoke-UpdateCommand docker @('build','--target','web-runtime','--build-arg','VITE_API_URL=/','-t',$images['wfc-web'],$source)

    foreach ($name in $names) {
        $raw = Invoke-UpdateCommand docker @('inspect','--type','container',$name)
        $c = @($raw | Out-String | ConvertFrom-Json)[0]
        if ($c.Config.Labels.'com.docker.compose.project' -ne 'wfc-restore' -or
            $c.Config.Labels.'com.docker.compose.service' -ne $name -or -not $c.State.Running) {
            throw "Expected a running wfc-restore service named $name."
        }
        $backup = "wfc-local/${name}:before-$stamp"
        Invoke-UpdateCommand docker @('image','tag',$c.Image,$backup)
        $previous[$name] = $backup
        $service = @{
            image = $images[$name]
            container_name = $name
            environment = @($c.Config.Env)
            networks = @{}
            restart = $c.HostConfig.RestartPolicy.Name
        }
        if ($c.HostConfig.Init) { $service.init = $true }
        if ($c.HostConfig.ReadonlyRootfs) { $service.read_only = $true }
        foreach ($network in $c.NetworkSettings.Networks.PSObject.Properties) {
            $config.networks[$network.Name] = @{ external = $true; name = $network.Name }
            $service.networks[$network.Name] = @{ aliases = @($network.Value.Aliases | Where-Object { $_ }) }
        }
        $service.volumes = @(foreach ($mount in $c.Mounts) {
            $entry = @{ type = $mount.Type; target = $mount.Destination; read_only = -not $mount.RW }
            switch ($mount.Type) {
                'volume' {
                    $config.volumes[$mount.Name] = @{ external = $true; name = $mount.Name }
                    $entry.source = $mount.Name
                }
                'bind' {
                    $entry.source = $mount.Source
                    if ($entry.source -match '^/(?:run/desktop/mnt/host|host_mnt|mnt)/([A-Za-z])/(.+)$') {
                        $entry.source = '{0}:/{1}' -f $Matches[1], $Matches[2]
                    }
                    $entry.bind = @{ create_host_path = $false }
                }
                default { throw "Unsupported mount type on ${name}: $($mount.Type)" }
            }
            $entry
        })
        $service.ports = @(foreach ($binding in $c.HostConfig.PortBindings.PSObject.Properties) {
            $target, $protocol = $binding.Name -split '/',2
            foreach ($port in $binding.Value) {
                $entry = @{ target = [int]$target; published = [string]$port.HostPort; protocol = $protocol }
                if ($port.HostIp) { $entry.host_ip = $port.HostIp }
                $entry
            }
        })
        $config.services[$name] = $service
    }

    Invoke-UpdateCompose @('config','--quiet')
    $up = @('up','-d','--no-deps','--no-build','--pull','never','--wait','--wait-timeout','180') + $names
    try {
        Invoke-UpdateCompose $up
        $ready = $false
        for ($attempt = 0; $attempt -lt 12; $attempt++) {
            $status = curl.exe --noproxy '*' --silent --max-time 3 --output NUL --write-out '%{http_code}' 'http://127.0.0.1:5173/'
            if ($LASTEXITCODE -eq 0 -and $status -eq '200') { $ready = $true; break }
            Start-Sleep -Seconds 2
        }
        if (-not $ready) { throw "WFC homepage failed. Last HTTP status: $status" }
        Invoke-UpdateCommand docker @('exec','wfc-web','grep','-rl','Equipment progress','/usr/share/nginx/html/assets')
    } catch {
        $reason = $_.Exception.Message
        Write-Warning $reason
        foreach ($name in $names) { $config.services[$name].image = $previous[$name] }
        try { Invoke-UpdateCompose $up }
        catch { throw "Rollback failed. Saved images: $($previous.Values -join ', '). Update error: $reason" }
        throw "Previous images restored. Update error: $reason"
    }

    Write-Host "WFC updated from origin/$Branch at $revision."
} finally {
    git -C $repository worktree remove $source
    if ($LASTEXITCODE -ne 0) { Write-Warning "Temporary worktree remains at $source." }
}
