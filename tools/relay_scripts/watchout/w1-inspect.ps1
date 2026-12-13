[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Watch-out M1 第 1 轮只读预检（mode=read）：不改生产，核对现役任务、新 Core 包差异、六文件候选哈希、维护副本与飞书/摘要目录。
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5) { throw 'host_not_51' }
$env:PSModulePath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
foreach ($name in @(Get-ChildItem Env: | Where-Object { $_.Name -like 'NODE_*' -or $_.Name -like 'I_CORE_*' -or $_.Name -like 'I_REMOTE_MCP_*' -or $_.Name -like 'GIT_*' } | ForEach-Object { $_.Name })) {
  Remove-Item -LiteralPath ('Env:' + $name)
}
function Test-Pinned([string]$file, [string]$expected) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $bytes = [IO.File]::ReadAllBytes($file)
  $lf = [Text.Encoding]::UTF8.GetBytes([Text.Encoding]::UTF8.GetString($bytes).Replace("`r`n", "`n"))
  try { $actual = @(foreach ($b in @($bytes, $lf)) { ([BitConverter]::ToString($sha.ComputeHash($b))).Replace('-', '').ToLowerInvariant() }) } finally { $sha.Dispose() }
  return ($actual -contains $expected)
}
$mjs = Join-Path $PSScriptRoot 'w1-inspect.mjs'
if (-not (Test-Pinned $mjs '4504f9d5c4157e7cb19026a6c47b5e05b5a3060dbf2e500b20c9d873f0648900')) { Write-Output '{"step":"launcher","ok":false,"detail":"mjs_hash_mismatch"}'; exit 1 }
if (-not (Test-Pinned (Join-Path $PSScriptRoot 'w1-common.mjs') '6c46442f71ae78ff3966a2f516e1b86773060893d73befb4924eaa79a772f26c')) { Write-Output '{"step":"launcher","ok":false,"detail":"common_hash_mismatch"}'; exit 1 }
$git = @(Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
if ($git.Count -ne 1) { Write-Output '{"step":"launcher","ok":false,"detail":"git_not_found"}'; exit 1 }
$running = @(Get-ScheduledTask | Where-Object { $_.TaskName -like 'HereIAm-iCoreSchema6-*' -and [string]$_.State -eq 'Running' })
if ($running.Count -ne 1) { Write-Output ('{"step":"launcher","ok":false,"detail":"running_tasks_' + $running.Count + '"}'); exit 1 }
$tokens = @()
foreach ($m in [regex]::Matches([string]$running[0].Actions[0].Arguments, '"([^"]*)"|(\S+)')) {
  if ($m.Groups[1].Success) { $tokens += $m.Groups[1].Value } else { $tokens += $m.Groups[2].Value }
}
$login = $null
for ($i = 0; $i -lt ($tokens.Count - 1); $i++) { if ($tokens[$i] -match '^-(Login)?ConfigurationPath$') { $login = $tokens[$i + 1] } }
if (-not $login) { Write-Output '{"step":"launcher","ok":false,"detail":"login_argument_missing"}'; exit 1 }
$config = [IO.File]::ReadAllText($login) | ConvertFrom-Json
$node = Join-Path $config.release_directory 'runtime\node.exe'
Write-Output '{"step":"launcher","ok":true,"detail":"mjs_hash_ok"}'
& $node $mjs --mode inspect --git $git[0].Source
exit $LASTEXITCODE
