# Exercise the updater's own functions against a disposable Git repository.
# No Docker calls, account files, live remotes or deployment.
$ErrorActionPreference = 'Stop'
$updater = (Resolve-Path (Join-Path $PSScriptRoot '../Update-WfcRestore.ps1')).Path
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($updater,[ref]$null,[ref]$errors)
if ($errors.Count) { throw 'Updater parse error' }
foreach ($name in @('Run-Native','Select-WfcRevision','Get-WfcHealthUri')) {
    $def = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    . ([ScriptBlock]::Create($def.Extent.Text))
}
function Expect-Rejection([scriptblock]$Action, [string]$Pattern) {
    try { & $Action }
    catch { if ($_.Exception.Message -match $Pattern) { return }; throw }
    throw "Required rejection missing: $Pattern"
}
Expect-Rejection { & $updater } 'ApprovedCommit'
Expect-Rejection { & $updater -ApprovedCommit 'main' } 'ApprovedCommit'
$work = Join-Path ([IO.Path]::GetTempPath()) ('wfc-r07-'+[guid]::NewGuid().ToString('N'))
$origin = Join-Path $work 'origin'
$copy = Join-Path $work 'copy'
try {
    Run-Native git @('init','--quiet','-b','main',$origin)
    Set-Content -LiteralPath (Join-Path $origin '.gitignore') -Value 'ignored'
    Run-Native git @('-C',$origin,'add','.gitignore')
    $cmd = @('-C',$origin,'-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','--quiet','-m')
    Run-Native git ($cmd + 'approved')
    $revision = Run-Native git @('-C',$origin,'rev-parse','HEAD')
    Run-Native git ($cmd + @('later','--allow-empty'))
    if ((Select-WfcRevision $copy $origin $revision) -cne $revision) { throw 'Revision mismatch' }
    if ((Run-Native git @('-C',$copy,'rev-parse','HEAD')) -cne $revision) { throw 'Unexpected checkout' }
    Expect-Rejection { Select-WfcRevision $copy $origin 'main' } 'exact Git'
    Expect-Rejection { Select-WfcRevision $copy 'wrong' $revision } 'remote'
    Set-Content -LiteralPath (Join-Path $copy 'ignored') -Value 'fixture'
    Expect-Rejection { Select-WfcRevision $copy $origin $revision } 'clean dedicated'
    $web = @{Config=@{Labels=@{'com.docker.compose.project'='wfc-restore';'com.docker.compose.service'='web'}}
        HostConfig=@{PortBindings=@{'80/tcp'=@(@{HostIp='127.0.0.1';HostPort='5182'})}}}
    if ((Get-WfcHealthUri $web).AbsoluteUri -ne 'http://127.0.0.1:5182/health') { throw 'Health URL mismatch' }
    $web.HostConfig.PortBindings.'80/tcp' += @{HostIp='127.0.0.1';HostPort='5183'}
    Expect-Rejection { Get-WfcHealthUri $web } 'one fixed'
    Write-Output 'Restore revision, ignored files and HTTP binding checks passed.'
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -Recurse -Force -LiteralPath $work }
}
