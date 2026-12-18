param([string]$Model = 'openai/gpt-oss-120b')
$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path -LiteralPath $envFile)) { New-Item -ItemType File -Path $envFile | Out-Null }
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = Get-Acl -LiteralPath $envFile
$acl.SetAccessRuleProtection($true, $false)
$acl.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
Set-Acl -LiteralPath $envFile -AclObject $acl
$secureKey = Read-Host 'Groq API key (hidden; never paste it into chat)' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try {
  $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
  if ($key -notmatch '^gsk_[a-zA-Z0-9_-]+$') { throw 'Expected a Groq gsk_ API key.' }
  $existing = [IO.File]::ReadAllLines($envFile) | Where-Object { $_ -notmatch '^(GROQ_API_KEY|GROQ_MODEL|POLYMATH_PROVIDER|GROQ_ALLOW_REQUESTS)=' }
  $lines = @($existing) + @('POLYMATH_PROVIDER=groq', ('GROQ_MODEL=' + $Model), ('GROQ_API_KEY=' + $key), 'GROQ_ALLOW_REQUESTS=false')
  [IO.File]::WriteAllLines($envFile, $lines, (New-Object Text.UTF8Encoding($false)))
} finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $key = $null; $lines = $null }
$consent = Read-Host 'Enable Groq API requests using your account quota/billing? Type ENABLE to opt in'
if ($consent -ceq 'ENABLE') {
  $content = [IO.File]::ReadAllText($envFile).Replace('GROQ_ALLOW_REQUESTS=false', 'GROQ_ALLOW_REQUESTS=true')
  [IO.File]::WriteAllText($envFile, $content, (New-Object Text.UTF8Encoding($false)))
  $content = $null
}
Write-Host 'Groq configuration saved. The key was not printed. This project is in OneDrive; file permissions do not prevent cloud synchronization.'
