[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:LOCALAPPDATA 'WFC-AI\AccountEncryption'
[void][IO.Directory]::CreateDirectory($directory)
$info = Get-Item -LiteralPath $directory
if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Expected a private local directory.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
Set-Acl -LiteralPath $directory -AclObject $acl
$path = Join-Path $directory 'wfc-account-key'
if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
    $temp = Join-Path $directory ([guid]::NewGuid().ToString('N'))
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 32
    try {
        $rng.GetBytes($bytes)
        [IO.File]::WriteAllText($temp, [Convert]::ToBase64String($bytes), [Text.Encoding]::ASCII)
        [IO.File]::Move($temp, $path)
    } finally {
        $rng.Dispose()
        [Array]::Clear($bytes, 0, $bytes.Length)
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}
if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Expected a regular encryption key file.' }
$path
