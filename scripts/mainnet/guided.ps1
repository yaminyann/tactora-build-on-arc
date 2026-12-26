# Guided mainnet steps for one operator. YOU run this, on your own PC, in your own PowerShell window.
# It only calls the scripts beside it (deploy.ts, apply-config.ts, verify.ts). The private key is asked with a hidden prompt,
# stays in this process only, is never written to a file or to the shell history, and is removed when the script ends.
# Never give the key or a seed phrase to anyone, including an assistant.
#
#   powershell -ExecutionPolicy Bypass -File scripts\mainnet\guided.ps1            check only: no key, sends nothing
#   powershell -ExecutionPolicy Bypass -File scripts\mainnet\guided.ps1 -Deploy    deploy (asks for the key, then a typed yes)
#   powershell -ExecutionPolicy Bypass -File scripts\mainnet\guided.ps1 -Apply     48 hours later: apply the settings, then verify
#
# Messages are in Banglish on purpose (the Windows console cannot draw Bangla letters well).
param([switch]$Deploy, [switch]$Apply)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')
$bun = Join-Path $HOME '.bun\bin\bun.exe'
if (-not (Test-Path $bun)) { $bun = 'bun' }

# The reviewed code (DEPLOYMENT_READINESS_REPORT.md section 7). Change these only together with the report.
$expected = @(
  '0x3a21088a6e8c6bbd07b354bbd23aa3fff5004ca5d76118924bb4ed95382268ed',
  '0x652f5117dfe1830b40adbdae9d3333516911c4d9fe187ab31d7f628d583e8615',
  '0xb4703ba1503f3617c6f63590d37117dc200897583f8774494314e3feedf62468'
)

# The same overrides the kit reads, so a rehearsal on a local fork stays away from the real files.
$config = if ($env:MAINNET_CONFIG_FILE) { $env:MAINNET_CONFIG_FILE } else { 'deploy/mainnet-config.json' }
$record = if ($env:MAINNET_OUT_FILE) { $env:MAINNET_OUT_FILE } else { 'deploy/mainnet-deployment.json' }
$backupRoot = if ($env:MAINNET_BACKUP_ROOT) { $env:MAINNET_BACKUP_ROOT } else { [Environment]::GetFolderPath('MyDocuments') }

$script:output = ''
function Invoke-Kit([string]$name, [string[]]$extra = @()) {
  $ErrorActionPreference = 'Continue' # bun writes progress to stderr, which is not a failure
  & $bun run "scripts/mainnet/$name" @extra 2>&1 | ForEach-Object { "$_" } | Tee-Object -Variable lines | Out-Host
  $script:output = $lines -join "`n"
  return $LASTEXITCODE
}

function Read-Key([string]$who) {
  Write-Host ''
  Write-Host 'Eta nijer PowerShell window hote hobe, Claude app-er Terminal panel na.' -ForegroundColor Yellow
  $secure = Read-Host "$who wallet-er PRIVATE KEY paste korun (right-click), screen-e dekhabe na" -AsSecureString
  $key = [System.Net.NetworkCredential]::new('', $secure).Password.Trim()
  if ($key -match '^[0-9a-fA-F]{64}$') { $key = "0x$key" } # MetaMask exports without 0x
  if ($key -notmatch '^0x[0-9a-fA-F]{64}$') { throw 'Eta private key na (64 ta hex character). Seed phrase dile hobe na. Kichu pathano hoyni.' }
  return $key
}

function Confirm-Word([string]$word, [string]$question) {
  if ((Read-Host "$question  '$word' likhun") -ceq $word) { return $true }
  Write-Host 'Bondho kora holo. Kichu pathano hoyni.'
  return $false
}

try {
  if ($Apply) {
    if (-not (Test-Path $record)) { throw "$record nei: age -Deploy korte hobe." }
    if ((Invoke-Kit 'apply-config.ts') -ne 0) { throw 'Chain porte parlam na. Kichu pathano hoyni.' }
    if ($script:output -notmatch '(?m)^READY ') { Write-Host 'Ekhono apply korar kichu nei (48 ghonta opekkha, ba age-i hoye geche).'; return }
    $rec = Get-Content $record -Raw | ConvertFrom-Json
    if ($rec.owner -ne $rec.deployer) { Write-Host 'Owner deploy wallet theke alada. Owner Safe hole APPLY likhben na: upore to ar data gulo Safe app theke pathan.' -ForegroundColor Yellow }
    if (-not (Confirm-Word 'APPLY' 'Upore READY settings gulo apply korte')) { return }
    $env:MAINNET_DEPLOYER_PRIVATE_KEY = Read-Key 'Owner'
    $env:MAINNET_CONFIRM = 'APPLY_ON_MAINNET'
    if ((Invoke-Kit 'apply-config.ts' @('--broadcast')) -ne 0) { throw 'Apply shesh hoyni. Uporer lekha dekhun; abar chalale baki gulo hobe.' }
    Remove-Item Env:MAINNET_DEPLOYER_PRIVATE_KEY, Env:MAINNET_CONFIRM
    $null = Invoke-Kit 'verify.ts'
    return
  }

  Write-Host 'Check cholche (kichu pathano hobe na)...'
  if ((Invoke-Kit 'deploy.ts') -ne 0) { Write-Host 'Config ba chain check pass korenni: uporer FAIL line gulo thik korte hobe.' -ForegroundColor Yellow; return }
  foreach ($f in $expected) { if (-not $script:output.Contains($f)) { throw 'Fingerprint mileni: eta review kora code na. Thamun.' } }
  Write-Host 'Check pass, tin fingerprint-i milse.' -ForegroundColor Green
  if (-not $Deploy) { return }

  if (Test-Path $record) { throw "Age-i deploy hoyeche ($record ache). Abar chalale notun contract hoye jabe." }
  $env:MAINNET_DEPLOYER_PRIVATE_KEY = Read-Key 'Deploy'
  # The same checks with the key: shows the deployer address, its balance and whether it is the owner. Still sends nothing.
  if ((Invoke-Kit 'deploy.ts') -ne 0) { throw 'Check pass korenni. Kichu pathano hoyni.' }
  if ($script:output -match 'is a single key, or an address with nothing on it') {
    Write-Host 'Owner ekta single wallet (Safe na). Ei key harale ba churi hole contract-er niyontron chole jabe.' -ForegroundColor Yellow
    if (-not (Confirm-Word 'SINGLE' 'Bujhe egote')) { return }
    $env:MAINNET_ALLOW_NON_SAFE_OWNER = 'yes'
  }
  Write-Host 'External audit ekhono hoyni: contract-e bug thakle user-der taka harate pare, ar deploy ferano jay na.' -ForegroundColor Yellow
  Write-Host 'Uporer deployer address ta apnar kina milie nin.'
  if (-not (Confirm-Word 'DEPLOY' 'Mainnet-e asol deploy korte')) { return }

  $env:MAINNET_CONFIRM = 'DEPLOY_TO_MAINNET'
  $code = Invoke-Kit 'deploy.ts' @('--broadcast')
  # Keep a copy outside the repository: both files are git-ignored, and the output holds the addresses and the owner calls.
  $backup = Join-Path $backupRoot ('tactora-mainnet-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  $null = New-Item -ItemType Directory -Force $backup
  Set-Content -Path (Join-Path $backup 'deploy-output.txt') -Value $script:output
  foreach ($f in $config, $record) { if (Test-Path $f) { Copy-Item $f $backup } }
  Write-Host "Copy rakha hoyeche: $backup"
  if ($code -ne 0) { throw 'Deploy majhkhane theme geche. Abar chalaben na; uporer lekha (ba backup folder) diye sahajjo nin.' }
  Write-Host 'Deploy hoyeche. 48 ghonta por -Apply chalan.' -ForegroundColor Green
}
finally {
  Remove-Item Env:MAINNET_DEPLOYER_PRIVATE_KEY, Env:MAINNET_CONFIRM, Env:MAINNET_ALLOW_NON_SAFE_OWNER -ErrorAction SilentlyContinue
}
