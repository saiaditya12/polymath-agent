param(
  [string]$Account='second',
  [ValidateSet('start','login','pause','resume','retry','stop','dashboard','status','report','accounts')][string]$Action='start',
  [string]$Weeks='1-12',
  [string]$Difficulties='easy,medium,hard',
  [ValidateRange(0,5)][int]$Retries=5,
  [ValidateRange(1,240)][int]$SetAttempts=40,
  [ValidateRange(1,240)][int]$QuestionMinutes=10,
  [ValidateRange(1,240)][int]$SetMinutes=30,
  [string]$Model='',
  [string]$FallbackModels='',
  [switch]$Practice,[switch]$Submit,[switch]$Finalize,[switch]$AllowLocalExecution,[switch]$ReplaceExisting
)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
  if($Action -ne 'start'){
    $controlArgs=@('src/cli.js',$Action)
    if($Action -ne 'accounts'){$controlArgs+=@('--account',$Account)}
    & node @controlArgs
    exit $LASTEXITCODE
  }
  $env:POLYMATH_PROVIDER='groq'
  if($FallbackModels){$env:GROQ_FALLBACK_MODELS=$FallbackModels}
  if($Practice){$Submit=$true;$Finalize=$true;$AllowLocalExecution=$true;$ReplaceExisting=$true}
  $agentArgs=@('src/cli.js','start','--account',$Account,'--weeks',$Weeks,'--difficulties',$Difficulties,'--authorization',('authorization.'+$Account+'.json'),'--mode',$(if($Submit){'submit'}else{'review'}),'--retries',[string]$Retries)
  if($Finalize){$agentArgs+='--finalize'}
  if($AllowLocalExecution){$agentArgs+='--allow-local-execution'}
  if($ReplaceExisting){$agentArgs+='--replace-existing'}
  if($Model){$agentArgs+=@('--model',$Model)}
  $agentArgs+=@('--set-attempts',[string]$SetAttempts,'--question-minutes',[string]$QuestionMinutes,'--set-minutes',[string]$SetMinutes)
  & node @agentArgs
  exit $LASTEXITCODE
} finally {Pop-Location}
