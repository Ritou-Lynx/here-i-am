[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Watch-out M1 第 2 轮生产部署（mode=write）：用户点 👍 后运行，换新 Core 包 + MCP 候选 8a33c353 + 写 watchout/notes_diary 配置 + 更新 life-digest。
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
$mjs = Join-Path $PSScriptRoot 'w1-deploy.mjs'
if (-not (Test-Pinned $mjs 'f8b8b3e9ce7483bad769def5ba1ebedda5848e0d72abae5c6fe95ef8c5e15e01')) { Write-Output '{"step":"launcher","ok":false,"detail":"mjs_hash_mismatch"}'; exit 1 }
if (-not (Test-Pinned (Join-Path $PSScriptRoot 'w1-common.mjs') '802a615c03e2fa68e2a9cdd93e0fc4dcff9513bf8980f61a59e7e200e6e844bd')) { Write-Output '{"step":"launcher","ok":false,"detail":"common_hash_mismatch"}'; exit 1 }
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
& $node $mjs --mode deploy --git $git[0].Source
exit $LASTEXITCODE
