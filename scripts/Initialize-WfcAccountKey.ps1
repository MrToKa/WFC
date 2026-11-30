[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'Update-WfcRestore.ps1') -InitializeAccountKey
