#Requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Update')]
param(
    [Parameter(ParameterSetName='Update')][string]$ApprovedCommit,
    [Parameter(ParameterSetName='Cad')][switch]$RepairCadConverter,
    [Parameter(ParameterSetName='Account')][switch]$RepairAccountKey,
    [Parameter(ParameterSetName='Initialize')][switch]$InitializeAccountKey
)

$ErrorActionPreference = 'Stop'
if ($PSCmdlet.ParameterSetName -eq 'Update' -and $ApprovedCommit -cnotmatch '\A[0-9a-f]{40}\z') {
    throw 'Supply the full independently approved Git revision with -ApprovedCommit.'
}
$OutputEncoding = [Text.UTF8Encoding]::new($false)

# Also used by Initialize-WfcAccountKey.ps1. Keep the repair self-contained
# when the restored checkout is pinned to an older container revision.
function Set-PrivateKeyAcl([IO.FileSystemInfo]$Item, [Security.Principal.SecurityIdentifier]$Sid) {
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'The account encryption path must not be a reparse point.'
    }
    $section = [Security.AccessControl.AccessControlSections]::Access
    $isDirectory = $Item -is [IO.DirectoryInfo]
    if ($isDirectory) {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $inheritance = 'OICI'
    } else {
        $acl = [Security.AccessControl.FileSecurity]::new()
        $inheritance = ''
    }
    # Use the SID in the binary DACL throughout. Set-Acl can resolve account
    # names through the PowerShell provider even with a SID-based rule.
    $acl.SetSecurityDescriptorSddlForm("D:P(A;${inheritance};FA;;;$($Sid.Value))", $section)
    if ($PSVersionTable.PSEdition -eq 'Core') {
        [IO.FileSystemAclExtensions]::SetAccessControl($Item, $acl)
        $actual = [IO.FileSystemAclExtensions]::GetAccessControl($Item, $section)
    } else {
        $Item.SetAccessControl($acl)
        $actual = $Item.GetAccessControl($section)
    }
    $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $expected = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))[0]
    if (-not $actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference.Value -cne $Sid.Value -or $rules[0].IsInherited -or
        $rules[0].AccessControlType -ne $expected.AccessControlType -or
        $rules[0].FileSystemRights -ne $expected.FileSystemRights -or
        $rules[0].InheritanceFlags -ne $expected.InheritanceFlags -or
        $rules[0].PropagationFlags -ne $expected.PropagationFlags) {
        throw 'Windows did not apply the private account encryption permissions.'
    }
}

function Initialize-AccountKeyFile {
    $parent = [IO.Directory]::CreateDirectory((Join-Path $env:LOCALAPPDATA 'WFC-AI'))
    if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Expected a local secrets directory.' }
    $directory = [IO.Directory]::CreateDirectory((Join-Path $parent.FullName 'AccountEncryption'))
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    Set-PrivateKeyAcl $directory $sid
    $path = Join-Path $directory.FullName 'wfc-account-key'
    if ([IO.File]::Exists($path)) {
        Set-PrivateKeyAcl ([IO.FileInfo]::new($path)) $sid
        return $path
    }
    $temp = Join-Path $directory.FullName ([guid]::NewGuid().ToString('N'))
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 32
    try {
        $stream = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
        try {
            $rng.GetBytes($bytes)
            $encoded = [Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String($bytes))
            try { $stream.Write($encoded, 0, $encoded.Length) }
            finally { [Array]::Clear($encoded, 0, $encoded.Length) }
        } finally { $stream.Dispose() }
        Set-PrivateKeyAcl ([IO.FileInfo]::new($temp)) $sid
        try { [IO.File]::Move($temp, $path) }
        catch [IO.IOException] { if (-not [IO.File]::Exists($path)) { throw } }
        Set-PrivateKeyAcl ([IO.FileInfo]::new($path)) $sid
    } finally {
        $rng.Dispose()
        [Array]::Clear($bytes, 0, $bytes.Length)
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
    return $path
}

if ($InitializeAccountKey) {
    Initialize-AccountKeyFile
    return
}

function Run-Native([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed (exit $LASTEXITCODE)." }
}

function Select-WfcRevision([string]$Path, [string]$Remote, [string]$Revision) {
    if ($Revision -cnotmatch '\A[0-9a-f]{40}\z') { throw 'Expected an exact Git commit.' }
    if (-not (Test-Path -LiteralPath $Path)) {
        Run-Native git @('init', '--quiet', $Path) | Out-Null
        Run-Native git @('-C', $Path, 'remote', 'add', 'origin', $Remote) | Out-Null
    }
    if ((Run-Native git @('-C', $Path, 'remote', 'get-url', 'origin')) -cne $Remote) {
        throw 'Unexpected Git remote.'
    }
    $status = @('-C', $Path, 'status', '--porcelain', '--ignored', '--untracked-files=all')
    if (Run-Native git $status) { throw 'Expected a clean dedicated checkout, including ignored files.' }
    Run-Native git @('-C', $Path, 'fetch', '--depth', '1', '--no-tags', 'origin', $Revision) | Out-Null
    if ((Run-Native git @('-C', $Path, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}')) -cne $Revision) {
        throw 'Fetched revision differs from approval.'
    }
    Run-Native git @('-C', $Path, 'checkout', '--quiet', '--detach', $Revision) | Out-Null
    if ((Run-Native git @('-C', $Path, 'rev-parse', 'HEAD')) -cne $Revision -or (Run-Native git $status)) {
        throw 'Checkout does not match approved revision.'
    }
    return $Revision
}

function Get-WfcHealthUri($Web) {
    $ports = @($Web.HostConfig.PortBindings.'80/tcp')
    if ($Web.Config.Labels.'com.docker.compose.project' -ne 'wfc-restore' -or
        $Web.Config.Labels.'com.docker.compose.service' -ne 'web' -or $ports.Count -ne 1 -or
        $ports[0].HostPort -notmatch '\A[1-9][0-9]{0,4}\z' -or [int]$ports[0].HostPort -gt 65535) {
        throw 'Expected one fixed web HTTP binding.'
    }
    $ip = [string]$ports[0].HostIp
    if (!$ip -or $ip -eq '0.0.0.0') { $ip = '127.0.0.1' }
    if ($ip -eq '::') { $ip = '::1' }
    $address = [Net.IPAddress]::Parse($ip)
    return [UriBuilder]::new('http', $address.ToString(), [int]$ports[0].HostPort, 'health').Uri
}

$project = 'wfc-restore'
$source = 'D:\WFC-Restore-Source'
$repo = 'https://github.com/MrToKa/WFC.git'
$services = @('api', 'web', 'cad-converter', 'project-assistant')
$api = 'wfc-restore-api-1'
$commit = $null
$cadTmpfs = '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777'
if ($RepairCadConverter) { $services = @('cad-converter') }
if ($RepairAccountKey) { $services = @('api', 'project-assistant') }

function Get-HostBindPath([string]$Path) {
    if ($Path -match '^/(?:run/desktop/mnt/host|host_mnt|mnt)/([A-Za-z])/(.+)$') {
        return '{0}:/{1}' -f $Matches[1], $Matches[2]
    }
    return $Path
}

function Resolve-AccountKeyFile($Containers) {
    $paths = @(foreach ($c in $Containers) {
        if ($c.Config.Labels.'com.docker.compose.service' -notin @('api','project-assistant')) { continue }
        $setting = @($c.Config.Env | Where-Object { $_ -like 'WFC_ACCOUNT_KEY_FILE=*' } | Select-Object -First 1)
        $destination = '/run/secrets/wfc-account-key'
        if ($setting.Count) { $destination = $setting[0].Substring('WFC_ACCOUNT_KEY_FILE='.Length) }
        foreach ($m in $c.Mounts) {
            if ($m.Destination -ne $destination) { continue }
            if ($m.Type -ne 'bind') { throw 'The account encryption key already uses a managed volume. Preserve that key before changing its mount.' }
            (Get-Item -LiteralPath (Get-HostBindPath $m.Source) -ErrorAction Stop).FullName
        }
    })
    if ($env:WFC_ACCOUNT_KEY_FILE) {
        $paths += (Get-Item -LiteralPath $env:WFC_ACCOUNT_KEY_FILE -ErrorAction Stop).FullName
    }
    $paths = @($paths | Sort-Object -Unique)
    if ($paths.Count -gt 1) { throw 'The deployment identifies different account encryption key files. Restore the original shared encryption file.' }
    if ($paths.Count) { $file = $paths[0] }
    else {
        $file = Join-Path $env:LOCALAPPDATA 'WFC-AI\AccountEncryption\wfc-account-key'
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $query = @'
const {Client}=require('pg');
(async()=>{const db=new Client({connectionString:process.env.DATABASE_URL});
try {await db.connect();
const table=await db.query("SELECT to_regclass('account_openai_keys') AS id");
if(table.rows[0].id && (await db.query('SELECT 1 FROM account_openai_keys LIMIT 1')).rowCount) throw Error();
}finally{await db.end();}})().catch(()=>{process.exitCode=1});
'@
            $query | docker exec -i -w /app $api node -
            if ($LASTEXITCODE -ne 0) { throw 'Cannot safely generate a key. Check the database and restore the original encryption file if personal keys already exist.' }
        }
        $file = Initialize-AccountKeyFile
    }
    $encoded = [IO.File]::ReadAllText($file).Trim()
    $key = [Convert]::FromBase64String($encoded)
    try {
        if ($key.Length -ne 32 -or [Convert]::ToBase64String($key) -cne $encoded) { throw 'Invalid account encryption file. Restore its original contents.' }
    } finally { [Array]::Clear($key,0,$key.Length) }
    return (Get-Item -LiteralPath $file).FullName
}

function Test-KeyMount([string]$File, $Containers) {
    $script = @'
const fs = require('node:fs');
try {
  const value = fs.readFileSync('/run/secrets/wfc-account-key','utf8').trim();
  const bytes = Buffer.from(value,'base64');
  if (bytes.length !== 32 || bytes.toString('base64') !== value) throw Error();
} catch { console.error('The service user cannot read a valid account encryption file.'); process.exitCode=1; }
'@
    foreach ($c in $Containers) {
        if ($c.Config.Labels.'com.docker.compose.service' -notin @('api','project-assistant')) { continue }
        $argsList = @('run','--rm','-i','--network','none','--read-only','--cap-drop','ALL',
            '--security-opt','no-new-privileges','--mount',"type=bind,source=$File,target=/run/secrets/wfc-account-key,readonly")
        if ($c.Config.User) { $argsList += @('--user', $c.Config.User) }
        $argsList += @('--entrypoint','node', $c.Image, '-')
        $script | docker @argsList
        if ($LASTEXITCODE -ne 0) { throw 'Docker could not read the encryption file with the service user. The live services have not been recreated.' }
    }
}

$probe = @'
const { Client } = require('pg');
const http = require('node:http');
const https = require('node:https');
async function main() {
  const db = new Client({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000, query_timeout: 4000});
  try { await db.connect(); await db.query('SELECT 1'); }
  catch (error) { throw new Error('PostgreSQL: ' + (error.code || 'connection failed')); }
  finally { await db.end().catch(() => {}); }

  const protocol = process.env.MINIO_USE_SSL === 'true' ? 'https:' : 'http:';
  const minio = new URL(protocol + '//localhost/minio/health/ready');
  minio.hostname = process.env.MINIO_ENDPOINT;
  minio.port = process.env.MINIO_PORT || '9000';
  const storage = await fetch(minio, {signal: AbortSignal.timeout(4000)})
    .catch(error => { throw new Error('MinIO: ' + (error.cause?.code || 'connection failed')); });
  if (!storage.ok) throw new Error('MinIO readiness: HTTP ' + storage.status);

  const publicOrigin = new URL(process.env.WFC_PREPARER_PUBLIC_ORIGIN);
  const sessionUrl = new URL('/api/session', process.env.WFC_PREPARER_INTERNAL_ORIGIN);
  await new Promise((resolve, reject) => {
    const transport = sessionUrl.protocol === 'https:' ? https : http;
    transport.get(sessionUrl, {
      headers: {host: publicOrigin.host, origin: publicOrigin.origin, accept: 'application/json'},
      signal: AbortSignal.timeout(4000)
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Model Preparer session: HTTP ' + response.statusCode));
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (body.length > 65536) response.destroy(new Error('Preparer session response is too large.'));
      });
      response.on('error', reject);
      response.on('end', () => {
        try {
          if (typeof JSON.parse(body).authenticated === 'boolean') { resolve(); return; }
        } catch {}
        reject(new Error('Unexpected Preparer session response.'));
      });
    }).on('error', error => reject(new Error('Model Preparer: ' + (error.code || 'connection failed'))));
  });
}
main().then(() => console.log('PostgreSQL, MinIO and Model Preparer reachable from WFC API'))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
'@

function Test-Dependencies {
    $probe | docker exec -i -w /app $api node -
    if ($LASTEXITCODE -ne 0) { throw 'Dependency check failed. See the error above.' }
}

function Test-AccountStorage {
    $roundTrip = @'
const {Client} = require('pg');
const {randomUUID, randomBytes} = require('node:crypto');
const {readFile} = require('node:fs/promises');
async function main() {
  const db = new Client({connectionString:process.env.DATABASE_URL, connectionTimeoutMillis:5000, query_timeout:5000});
  const owner = randomUUID(), email = owner + '@wfc-check.invalid';
  const testKey = 'sk-wfc-check-' + randomBytes(24).toString('hex');
  const {signAccessToken} = await import('./server/dist/server/auth.js');
  const bearer = signAccessToken(owner, email, false).token;
  const url = 'http://127.0.0.1:' + (process.env.API_PORT || 4000) + '/api/users/me/openai-key';
  async function settings(method, configured) {
    const response = await fetch(url, {method, redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{authorization:'Bearer ' + bearer, 'content-type':'application/json'},
      body: method === 'PUT' ? JSON.stringify({apiKey:testKey}) : undefined});
    if (!response.ok) throw Error('Account settings ' + method + ' returned HTTP ' + response.status);
    const status = await response.json();
    if (Object.keys(status).length !== 1 || status.configured !== configured) throw Error('Unexpected key status after ' + method);
  }
  await db.connect();
  let created = false;
  try {
    await db.query('INSERT INTO users(id,email,password_hash) VALUES ($1,$2,$3)', [owner,email,'disabled']);
    created = true;
    await settings('GET',false);
    await settings('PUT',true);
    await settings('GET',true);
    const {rows:[row]} = await db.query('SELECT sealed_key FROM account_openai_keys WHERE user_id=$1',[owner]);
    if (!row || row.sealed_key.includes(Buffer.from(testKey))) throw Error('Expected an encrypted account row');
    const token = (await readFile('/run/secrets/assistant-token','utf8')).trim();
    // An empty prompt reaches validation only after the worker authenticates and decrypts the envelope.
    // Validation stops before any provider call.
    const worker = await fetch(new URL('/account/page-request',process.env.WFC_ASSISTANT_URL), {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),body:'{}',
      headers:{authorization:'Bearer ' + token,'x-wfc-key-owner':owner,'x-wfc-sealed-key':row.sealed_key.toString('base64')}});
    if (worker.status !== 422 || (await worker.json()).error !== 'Invalid page assistant request') {
      throw Error('Assistant decryption check returned HTTP ' + worker.status);
    }
    await settings('DELETE',false);
    await settings('GET',false);
  } finally {
    try { if(created) await db.query('DELETE FROM users WHERE id=$1 AND email=$2',[owner,email]); }
    finally { await db.end(); }
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
'@
    $roundTrip | docker exec -i -w /app $api node -
    if ($LASTEXITCODE -ne 0) { throw 'The personal-key save/delete or Assistant decryption check failed.' }
    Write-Host 'WFC PERSONAL KEY READY: API save/read/delete and Assistant decryption passed.'
}

$names = @($services | ForEach-Object { "$project-$_-1" })
$raw = Run-Native docker (@('container', 'inspect') + $names)
$containers = @(($raw -join [Environment]::NewLine) | ConvertFrom-Json | ForEach-Object { $_ })
foreach ($container in $containers) {
    $labels = $container.Config.Labels
    if ($labels.'com.docker.compose.project' -ne $project -or
        $labels.'com.docker.compose.service' -notin $services) { throw "Unexpected container: $($container.Name)" }
}
Test-Dependencies

if ($RepairAccountKey) {
    foreach ($c in $containers) {
        if ($c.Config.Image -notmatch ':git-([a-f0-9]{40})$') { throw 'Expected GitHub-built restored API and Assistant images.' }
        if ($commit -and $commit -ne $Matches[1]) { throw 'API and Assistant have different image revisions. Run a normal update first.' }
        $commit = $Matches[1]
    }
    if ($commit -ne (Run-Native git @('-C', $source, 'rev-parse', 'HEAD')) -or
        -not (Test-Path -LiteralPath (Join-Path $source 'scripts/Initialize-WfcAccountKey.ps1'))) {
        throw 'The restored checkout must match the running personal-key release. Use -ApprovedCommit to align the images.'
    }
} elseif ($RepairCadConverter) {
    $imageTag = $containers[0].Config.Image
    if ($imageTag -notmatch '^wfc-restore/cad-converter:git-([a-f0-9]{40})$') {
        throw 'Expected a GitHub-built restored CAD Converter image.'
    }
    $commit = $Matches[1]
    Write-Host "Repairing CAD Converter at $commit"
} else {
    $commit = Select-WfcRevision $source $repo $ApprovedCommit
    Write-Host "Approved Git revision: $commit"
}

$webInfo = Run-Native docker @('container', 'inspect', "$project-web-1")
$healthUri = Get-WfcHealthUri @(($webInfo -join [Environment]::NewLine) | ConvertFrom-Json)[0]
$config = @{ services = @{}; networks = @{}; volumes = @{} }
$alreadyCurrent = $true
if (-not $RepairCadConverter) {
    $accountFile = Resolve-AccountKeyFile $containers
    Test-KeyMount $accountFile $containers
}
foreach ($container in $containers) {
    $name = $container.Config.Labels.'com.docker.compose.service'
    $image = "$project/$($name):git-$commit"
    if ($container.Config.Image -ne $image -or -not $container.State.Running -or
        ($container.State.Health -and $container.State.Health.Status -ne 'healthy')) {
        $alreadyCurrent = $false
    }

    $build = @{ context = $source }
    switch ($name) {
        'api' { $build.target = 'api-runtime' }
        'web' {
            $build.target = 'web-runtime'
            $build.args = @{ VITE_API_URL = '/'; VITE_CAD_DESIGN_ENABLED = 'true' }
        }
        'cad-converter' { $build.dockerfile = 'Dockerfile.cad-converter' }
        'project-assistant' { $build.context = Join-Path $source 'ai-assistant' }
    }
    $service = @{
        image = $image
        build = $build
        environment = @($container.Config.Env)
        restart = $container.HostConfig.RestartPolicy.Name
        networks = @{}
    }
    if ($name -eq 'project-assistant') { $service.command = @($container.Config.Cmd) }
    if ($container.Config.StopSignal) { $service.stop_signal = $container.Config.StopSignal }
    if ($container.Config.StopTimeout) { $service.stop_grace_period = "$($container.Config.StopTimeout)s" }
    if ($container.HostConfig.Init -or $name -eq 'api') { $service.init = $true }
    if ($name -eq 'api' -and -not $container.HostConfig.Init) { $alreadyCurrent = $false }
    if ($container.HostConfig.ReadonlyRootfs) { $service.read_only = $true }
    $tmpfs = @($container.HostConfig.Tmpfs.PSObject.Properties | ForEach-Object {
        if ($_.Name) {
            if ($_.Value) { '{0}:{1}' -f $_.Name, $_.Value } else { $_.Name }
        }
    })
    if ($name -eq 'cad-converter') {
        if ($cadTmpfs -notin $tmpfs) { $alreadyCurrent = $false }
        $tmpfs = @($tmpfs | Where-Object { $_ -ne '/tmp' -and $_ -notlike '/tmp:*' })
        $tmpfs += $cadTmpfs
        $service.read_only = $true
    }
    if ($tmpfs.Count) { $service.tmpfs = $tmpfs }
    if ($RepairCadConverter -or $RepairAccountKey) { $service.Remove('build') }

    $health = $container.Config.Healthcheck
    if ($health.Test) {
        $service.healthcheck = @{ test = @($health.Test) }
        foreach ($item in @{ interval='Interval'; timeout='Timeout'; start_period='StartPeriod'; start_interval='StartInterval' }.GetEnumerator()) {
            $value = $health.($item.Value)
            if ($value -gt 0) { $service.healthcheck[$item.Key] = "$($value)ns" }
        }
        if ($health.Retries -gt 0) { $service.healthcheck.retries = $health.Retries }
    }
    foreach ($network in $container.NetworkSettings.Networks.PSObject.Properties) {
        $config.networks[$network.Name] = @{ external = $true; name = $network.Name }
        $aliases = @($network.Value.Aliases | Where-Object { $_ })
        $service.networks[$network.Name] = @{}
        if ($aliases.Count) { $service.networks[$network.Name].aliases = $aliases }
    }
    $service.volumes = @(foreach ($mount in $container.Mounts) {
        if ($name -in @('api','project-assistant') -and $mount.Destination -eq '/run/secrets/wfc-account-key') { continue }
        if ($name -eq 'project-assistant' -and $mount.Destination -eq '/run/secrets/openai-api-key') {
            $alreadyCurrent = $false
            continue
        }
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
            default { throw "Unexpected mount type $($mount.Type) for $name." }
        }
        $entry
    })
    if ($name -in @('api', 'project-assistant')) {
        $target = '/run/secrets/wfc-account-key'
        $current = @($container.Mounts | Where-Object { $_.Destination -eq $target })
        if ($current.Count -ne 1 -or $current[0].RW -or $current[0].Type -ne 'bind' -or
            [IO.Path]::GetFullPath((Get-HostBindPath $current[0].Source)) -ne $accountFile) { $alreadyCurrent = $false }
        $service.volumes += @{ type='bind'; source=$accountFile; target=$target; read_only=$true; bind=@{ create_host_path=$false } }
        $settings = @{ WFC_ACCOUNT_KEY_FILE=$target }
        if ($name -eq 'project-assistant') { $settings.WFC_ASSISTANT_API_URL = "http://${api}:4000" }
        foreach ($k in $settings.Keys) {
            $setting = "$k=$($settings[$k])"
            if ($setting -cnotin $service.environment) { $alreadyCurrent = $false }
            $service.environment = @($service.environment | Where-Object { $_ -cnotlike "$k=*" }) + $setting
        }
    }
    $service.ports = @(foreach ($binding in $container.HostConfig.PortBindings.PSObject.Properties) {
        $target, $protocol = $binding.Name -split '/', 2
        foreach ($port in $binding.Value) {
            $entry = @{ target = [int]$target; protocol = $protocol; published = [string]$port.HostPort }
            if ($port.HostIp) { $entry.host_ip = $port.HostIp }
            $entry
        }
    })
    $config.services[$name] = $service
}

if (-not $alreadyCurrent) {
    if (-not ($RepairCadConverter -or $RepairAccountKey)) {
        $config.services.web.depends_on = @{ api = @{ condition = 'service_healthy' } }
    }
    $json = ($config | ConvertTo-Json -Depth 30).Replace('$', '$$')
    $compose = @('compose', '-p', $project, '--project-directory', $source, '-f', '-')

    $json | docker @compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Compose validation failed.' }
    if (-not ($RepairCadConverter -or $RepairAccountKey)) {
        $json | docker @compose build @services
        if ($LASTEXITCODE -ne 0) { throw 'Build failed before container replacement.' }
    }

    # Record the exact local image IDs and verify the running containers below.
    $imageIds = @{}
    foreach ($name in $services) {
        $tag = $config.services[$name].image
        $id = Run-Native docker @('image','inspect','--format','{{.Id}}',$tag)
        if ($id -cnotmatch '\Asha256:[a-f0-9]{64}\z') { throw 'Cannot identify built image.' }
        $imageIds[$name] = $id
    }
    Test-Dependencies
    $json | docker @compose up -d --no-build --pull never --wait --wait-timeout 240 @services
    if ($LASTEXITCODE -ne 0) {
        docker ps -a --filter "label=com.docker.compose.project=$project"
        foreach ($serviceName in $services) {
            $failed = "$project-$serviceName-1"
            $status = docker inspect --format '{{json .State}}' $failed | ConvertFrom-Json
            if (-not $status.Running -or $status.Health.Status -eq 'unhealthy') {
                Write-Warning "Readiness failed for $failed. Review restricted logs on the host."
            }
        }
        throw 'Container update or health check failed.'
    }
    foreach ($name in $services) {
        $actual = Run-Native docker @('container','inspect','--format','{{.Image}}',"$project-$name-1")
        if ($actual -cne $imageIds[$name]) { throw "Running image mismatch for $name." }
        Write-Host "Verified $name $commit $actual"
    }
    Test-Dependencies
}
if ($RepairAccountKey -and -not $alreadyCurrent) {
    Run-Native docker @('restart', "$project-web-1") | Out-Null
}
if (-not $RepairCadConverter) { Test-AccountStorage }
$response = Invoke-WebRequest -UseBasicParsing -Uri $healthUri -MaximumRedirection 0 -TimeoutSec 15
if ($response.StatusCode -ne 200) { throw "WFC Web health returned HTTP $($response.StatusCode)." }
if ($RepairCadConverter) {
    Write-Host "WFC CAD CONVERTER READY: $commit - WFC HTTP 200"
} elseif ($alreadyCurrent) {
    Write-Host "WFC RESTORE ALREADY CURRENT: $commit - HTTP 200"
} else {
    Write-Host "WFC RESTORE UPDATED: $commit - HTTP 200"
}
