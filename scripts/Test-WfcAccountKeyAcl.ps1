#Requires -Version 5.1
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$original = $env:LOCALAPPDATA
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('wfc-acl-' + [guid]::NewGuid().ToString('N'))
$env:LOCALAPPDATA = $testRoot
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$section = [Security.AccessControl.AccessControlSections]::Access

# Reproduce the failing provider on a machine with or without domain access.
function Set-Acl { throw 'The trust relationship between this workstation and the primary domain failed.' }

try {
    $directory = [IO.Directory]::CreateDirectory((Join-Path $testRoot 'WFC-AI\AccountEncryption'))
    $first = & (Join-Path $PSScriptRoot 'Update-WfcRestore.ps1') -InitializeAccountKey
    $digest = (Get-FileHash -LiteralPath $first).Hash
    $second = & (Join-Path $PSScriptRoot 'Initialize-WfcAccountKey.ps1')
    if ($first -ne $second -or (Get-FileHash -LiteralPath $second).Hash -cne $digest) { throw 'Key changed on retry.' }
    if ([Convert]::FromBase64String([IO.File]::ReadAllText($first)).Length -ne 32) { throw 'Wrong key length.' }
    foreach ($item in @($directory, [IO.FileInfo]::new($first))) {
        if ($PSVersionTable.PSEdition -eq 'Core') { $acl = [IO.FileSystemAclExtensions]::GetAccessControl($item, $section) }
        else { $acl = $item.GetAccessControl($section) }
        $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
        if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or
            $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow' -or
            $rules[0].FileSystemRights -ne 'FullControl') { throw 'Unexpected key permissions.' }
    }
    Write-Output "PASS: private SID permissions and repeat initialization ($($PSVersionTable.PSEdition))."
} finally {
    $env:LOCALAPPDATA = $original
    # Remove only items created by this isolated test.
    $folder = Join-Path $testRoot 'WFC-AI\AccountEncryption'
    $file = Join-Path $folder 'wfc-account-key'
    if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    foreach ($d in @($folder, (Join-Path $testRoot 'WFC-AI'), $testRoot)) {
        if ([IO.Directory]::Exists($d)) { [IO.Directory]::Delete($d) }
    }
}
