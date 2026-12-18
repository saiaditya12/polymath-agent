param([Parameter(ValueFromRemainingArguments=$true)][string[]]$AgentArguments)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try { & node src/cli.js @AgentArguments; exit $LASTEXITCODE } finally { Pop-Location }
