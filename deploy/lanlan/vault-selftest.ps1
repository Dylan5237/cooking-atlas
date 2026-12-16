$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'vault.ps1')

$script:TestRoot = Join-Path $env:TEMP ('lanlan vault selftest ' + [guid]::NewGuid().ToString('N'))
[void][System.IO.Directory]::CreateDirectory($script:TestRoot)
$script:Passed = 0
$script:Failed = 0
$script:FixtureTemplate = Join-Path $script:TestRoot 'fixture-template.sqlite'
$script:CaseRoot = ''
$script:FakeRemoteHome = ''
$script:FakeRemoteDb = ''
$script:SshCalls = @()
$script:ScpCalls = @()
$script:SshBehavior = 'ok'
$script:ScpBehavior = 'ok'
$script:LastRemoteDir = ''
$script:FixedVaultName = $null
$script:FakeProtectedPaths = $null
$script:RealNewVaultBackupName = (Get-Command New-VaultBackupName).ScriptBlock
$script:RealNewVaultRestoreName = (Get-Command New-VaultRestoreName).ScriptBlock
$script:RealProtectedPaths = (Get-Command Get-VaultProtectedDatabasePaths).ScriptBlock
$script:PythonExe = Get-VaultPythonExe
$script:BashExe = $null
$programFiles = [Environment]::GetEnvironmentVariable('ProgramFiles')
if (-not [string]::IsNullOrWhiteSpace($programFiles)) {
  $gitBash = Join-Path $programFiles 'Git\bin\bash.exe'
  if (Test-Path -LiteralPath $gitBash -PathType Leaf) { $script:BashExe = $gitBash }
}
if ($null -eq $script:BashExe) {
  $bashCommand = Get-Command bash.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $bashCommand) { $script:BashExe = [string]$bashCommand.Source }
}

function New-VaultBackupName {
  if ($null -ne $script:FixedVaultName) { return $script:FixedVaultName }
  return (& $script:RealNewVaultBackupName)
}

function New-VaultRestoreName {
  if ($null -ne $script:FixedVaultName) { return $script:FixedVaultName }
  return (& $script:RealNewVaultRestoreName)
}

function Get-VaultProtectedDatabasePaths {
  if ($null -ne $script:FakeProtectedPaths) { return $script:FakeProtectedPaths }
  return (& $script:RealProtectedPaths)
}

function Invoke-VaultSshCapture {
  param([string]$SshHost, [string]$RemoteCommand)
  $script:SshCalls += [pscustomobject]@{ SshHost = $SshHost; RemoteCommand = $RemoteCommand }
  if ($RemoteCommand.Contains("`r")) { throw '假 SSH: 远端命令包含 CR' }
  if ($script:SshBehavior -eq 'throw') { throw '远端备份失败（DB）' }
  if ($script:SshBehavior -eq 'badhash') { return "not-a-sha256`n" }
  $match = [regex]::Match($RemoteCommand, 'DIR="\$BACKUPS/(restaurant-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{16})"')
  if (-not $match.Success) { throw '假 SSH: 未找到备份目录名' }
  $name = $match.Groups[1].Value
  $remoteDir = [System.IO.Path]::Combine($script:FakeRemoteHome, 'lanlan-v1', 'backups', $name)
  [void][System.IO.Directory]::CreateDirectory($remoteDir)
  $snapshot = Join-Path $remoteDir 'restaurant.sqlite'
  if ($script:SshBehavior -eq 'corrupt') {
    [System.IO.File]::WriteAllText($snapshot, 'not a sqlite database', (New-Object System.Text.UTF8Encoding($false)))
  } else {
    [System.IO.File]::Copy($script:FakeRemoteDb, $snapshot, $true)
  }
  $hash = Get-VaultFileSha256 -Path $snapshot
  $script:LastRemoteDir = $remoteDir
  return ($hash + "`n")
}

function Invoke-VaultScpDownload {
  param([string]$SshHost, [string]$RemoteRelativePath, [string]$LocalPath)
  $script:ScpCalls += [pscustomobject]@{ SshHost = $SshHost; RemoteRelativePath = $RemoteRelativePath; LocalPath = $LocalPath }
  if ($script:ScpBehavior -eq 'throw') { throw '下载备份失败（scp 退出码 1）' }
  if ($script:ScpBehavior -eq 'partial') {
    [System.IO.File]::WriteAllText($LocalPath, 'partial download', (New-Object System.Text.UTF8Encoding($false)))
    throw '下载备份失败（scp 退出码 1）'
  }
  if ($script:ScpBehavior -eq 'tamper') {
    [System.IO.File]::WriteAllText($LocalPath, 'tampered content', (New-Object System.Text.UTF8Encoding($false)))
    return
  }
  if ($script:ScpBehavior -eq 'missing') {
    if (Test-Path -LiteralPath $LocalPath) { [System.IO.File]::Delete($LocalPath) }
    return
  }
  $source = Join-Path $script:FakeRemoteHome ($RemoteRelativePath -replace '/', '\')
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw '下载备份失败（scp 退出码 1）' }
  [System.IO.File]::Copy($source, $LocalPath, $true)
}

function Assert-True {
  param([bool]$Condition, [string]$Message)
  if (-not $Condition) { throw $Message }
}

function Assert-Equal {
  param($Expected, $Actual, [string]$Message)
  if ($Expected -ne $Actual) {
    throw ($Message + ' (expected != actual)')
  }
}

function Assert-Throws {
  param([scriptblock]$Block, [string]$Pattern, [string]$Message, [string]$ForbiddenText = '')
  $threw = $false
  $errorText = ''
  try {
    & $Block | Out-Null
  } catch {
    $threw = $true
    $errorText = [string]$_.Exception.Message
  }
  if (-not $threw) { throw ($Message + ': 预期抛出异常') }
  if ($Pattern -ne '' -and $errorText -notmatch $Pattern) {
    throw ($Message + ': 异常信息不符合预期: ' + $errorText)
  }
  if ($ForbiddenText -ne '' -and $errorText.Contains($ForbiddenText)) {
    throw ($Message + ': 异常信息泄露了禁止输出的值')
  }
}

function Test-Case {
  param([string]$Name, [scriptblock]$Body)
  try {
    & $Body
    $script:Passed += 1
    Write-Output ('PASS ' + $Name)
  } catch {
    $script:Failed += 1
    Write-Output ('FAIL ' + $Name + ': ' + $_.Exception.Message)
  }
}

function Write-NoBomFile {
  param([string]$Path, [string]$Content)
  [System.IO.File]::WriteAllText($Path, $Content, (New-Object System.Text.UTF8Encoding($false)))
}

function New-FixtureDatabase {
  param([string]$Path)
  $parent = [System.IO.Path]::GetDirectoryName($Path)
  if (-not [System.IO.Directory]::Exists($parent)) { [void][System.IO.Directory]::CreateDirectory($parent) }
  [System.IO.File]::Copy($script:FixtureTemplate, $Path, $true)
}

function Set-TestSidecar {
  param([string]$Path)
  $hash = Get-VaultFileSha256 -Path $Path
  $name = [System.IO.Path]::GetFileName($Path)
  Write-NoBomFile -Path ($Path + '.sha256') -Content ($hash + '  ' + $name + "`n")
}

function New-TestCaseRoot {
  param([string]$Label = 'case')
  $root = Join-Path $script:TestRoot ($Label + ' ' + [guid]::NewGuid().ToString('N'))
  [void][System.IO.Directory]::CreateDirectory($root)
  $script:CaseRoot = $root
  $script:FakeRemoteHome = Join-Path $root 'remote home with space'
  $script:FakeRemoteDb = Join-Path $script:FakeRemoteHome 'lanlan-v1\data\restaurant.sqlite'
  New-FixtureDatabase -Path $script:FakeRemoteDb
  $script:SshCalls = @()
  $script:ScpCalls = @()
  $script:SshBehavior = 'ok'
  $script:ScpBehavior = 'ok'
  $script:LastRemoteDir = ''
  $script:FixedVaultName = $null
  $script:FakeProtectedPaths = $null
  return $root
}

function Get-TestDbFacts {
  param([string]$Path)
  $scriptText = @'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
def one(sql):
    row = db.execute(sql).fetchone()
    return row[0] if row else None
facts = {
    'sessions': one('SELECT COUNT(*) FROM sessions'),
    'invites': one('SELECT COUNT(*) FROM restaurants WHERE invite_code IS NOT NULL OR invite_expires_at IS NOT NULL'),
    'users': one('SELECT COUNT(*) FROM users'),
    'restaurants': one('SELECT COUNT(*) FROM restaurants'),
    'photos': one('SELECT COUNT(*) FROM photos'),
    'idempotency': one('SELECT COUNT(*) FROM idempotency'),
    'username': one('SELECT username FROM users'),
    'password_hash': one('SELECT password_hash FROM users'),
    'doc': one('SELECT doc FROM restaurants'),
    'invite_code': one('SELECT invite_code FROM restaurants'),
    'photo_hex': one('SELECT hex(bytes) FROM photos'),
    'photo_thumb_hex': one('SELECT hex(thumb) FROM photos'),
    'integrity': one('PRAGMA integrity_check'),
    'fk_count': one('SELECT COUNT(*) FROM pragma_foreign_key_check'),
}
db.close()
print(json.dumps(facts))
'@
  $result = Invoke-VaultPython -Script $scriptText -Arguments @($Path) -TimeoutMilliseconds 60000
  if ($result.ExitCode -ne 0) { throw ('无法读取测试数据库: ' + $result.StdOut + $result.StdErr) }
  return ($result.StdOut | ConvertFrom-Json)
}

function Invoke-TestDbSql {
  param([string]$Path, [string]$Sql)
  $scriptText = @'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.executescript(sys.argv[2])
db.commit()
db.close()
'@
  $result = Invoke-VaultPython -Script $scriptText -Arguments @($Path, $Sql) -TimeoutMilliseconds 60000
  if ($result.ExitCode -ne 0) { throw ('无法修改测试数据库: ' + $result.StdOut + $result.StdErr) }
}

function Read-TextFile {
  param([string]$Path)
  return [System.IO.File]::ReadAllText($Path)
}

function ConvertTo-TestMsysPath {
  param([string]$Path)
  $value = $Path -replace '\\', '/'
  if ($value -match '\A([A-Za-z]):/(.*)\z') {
    return ('/' + $Matches[1].ToLowerInvariant() + '/' + $Matches[2])
  }
  return $value
}

function Invoke-TestBash {
  param([string]$ScriptText, [hashtable]$Environment = $null)
  if ($null -eq $script:RemoteBashState) { throw '未初始化 Bash 测试环境' }
  $state = $script:RemoteBashState
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $state.BashExe
  $psi.Arguments = Format-VaultArgumentList -ArgumentList @('-c', $ScriptText)
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables['HOME'] = ConvertTo-TestMsysPath -Path $state.HomePath
  $psi.EnvironmentVariables['PATH'] = ((ConvertTo-TestMsysPath -Path $state.MockBin) + ':/usr/bin:/bin')
  $psi.EnvironmentVariables['VAULT_TEST_PY'] = $script:PythonExe
  $psi.EnvironmentVariables['VAULT_TEST_SQLITE_STUB'] = $state.PyStubPath
  if ($null -ne $Environment) {
    foreach ($key in $Environment.Keys) {
      $psi.EnvironmentVariables[$key] = [string]$Environment[$key]
    }
  }
  $process = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $process) { throw '无法启动 Git Bash' }
  try {
    $outTask = $process.StandardOutput.ReadToEndAsync()
    $errTask = $process.StandardError.ReadToEndAsync()
    try { $process.StandardInput.Close() } catch {}
    if (-not $process.WaitForExit(60000)) {
      try { $process.Kill() } catch {}
      throw 'Git Bash 测试超时'
    }
    $process.WaitForExit()
    return [pscustomobject]@{
      ExitCode = [int]$process.ExitCode
      StdOut = [string]$outTask.Result
      StdErr = [string]$errTask.Result
    }
  } finally {
    try { $process.Dispose() } catch {}
  }
}

$fixtureScript = @'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.executescript('''
CREATE TABLE restaurants (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  invite_code TEXT,
  invite_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_restaurants_invite_code
  ON restaurants(invite_code)
  WHERE invite_code IS NOT NULL;
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_users_restaurant ON users(restaurant_id);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE idempotency (
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (restaurant_id, request_id)
);
CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  thumb BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_photos_restaurant ON photos(restaurant_id);
PRAGMA user_version = 1;
''')
db.execute(
    'INSERT INTO restaurants (id, revision, doc, invite_code, invite_expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ('rest-1', 3, '{"name":"Test Restaurant","dishes":[{"name":"Tomato Egg"}],"members":[{"id":"user-1"}]}', 'FAKE_INVITE_SECRET_123', '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
)
db.execute(
    'INSERT INTO users (id, restaurant_id, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    ('user-1', 'rest-1', 'lanlan', 'FAKE_PASSWORD_HASH_SECRET', '2026-01-01T00:00:00.000Z'),
)
db.execute(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    ('FAKE_SESSION_TOKEN_HASH_SECRET_0123456789abcdef', 'user-1', 4102444800000, '2026-01-02T00:00:00.000Z'),
)
db.execute(
    'INSERT INTO idempotency (restaurant_id, request_id, actor_id, request_hash, created_revision, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ('rest-1', 'req-1', 'user-1', 'reqhash1', 3, '2026-01-02T00:00:00.000Z'),
)
db.execute(
    'INSERT INTO photos (id, restaurant_id, mime, width, height, bytes, thumb, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ('photo-1', 'rest-1', 'image/jpeg', 2, 2, b'\xff\xd8FAKE_PHOTO_SECRET_BYTES\xff\xd9', b'\xff\xd8FAKE_THUMB\xff\xd9', '2026-01-02T00:00:00.000Z'),
)
db.commit()
db.close()
'@
$fixtureResult = Invoke-VaultPython -Script $fixtureScript -Arguments @($script:FixtureTemplate) -TimeoutMilliseconds 60000
if ($fixtureResult.ExitCode -ne 0) {
  throw ('无法创建测试数据库模板: ' + $fixtureResult.StdOut + $fixtureResult.StdErr)
}

try {
  Test-Case '参数校验、命令行引用与远端脚本约束' {
    Assert-VaultSshHost -Value 'test-alias_1.example'
    Assert-Throws { Assert-VaultSshHost -Value '' } '缺少' '空主机'
    Assert-Throws { Assert-VaultSshHost -Value '-oProxyCommand=bad' } '格式无效' '选项注入主机'
    Assert-Throws { Assert-VaultSshHost -Value 'host name' } '格式无效' '带空格主机'
    Assert-Throws { Assert-VaultSshHost -Value 'host;rm' } '格式无效' '带分号主机'
    Assert-Throws { Assert-VaultSshHost -Value 'host"x' } '格式无效' '带引号主机'
    Assert-Throws { Assert-VaultSshHost -Value ('a' * 129) } '格式无效' '超长主机'

    $inputs = [string[]]@('a b', 'x"y', 'c:\dir with space\', ('line1' + [string][char]10 + 'line2'), '"$HOME/lanlan-v1/a b"')
    $code = 'import sys,json; print(json.dumps(sys.argv[1:]))'
    $argList = @('-I', '-c', $code)
    $argList += $inputs
    $result = Invoke-VaultProcess -FilePath $script:PythonExe -ArgumentList $argList -TimeoutMilliseconds 30000
    Assert-Equal 0 $result.ExitCode 'Python 参数回传应成功'
    $back = @($result.StdOut | ConvertFrom-Json | ForEach-Object { $_ })
    Assert-Equal $inputs.Count $back.Count '参数数量应一致'
    for ($i = 0; $i -lt $inputs.Count; $i++) {
      Assert-True ($inputs[$i] -ceq [string]$back[$i]) ('第 ' + $i + ' 个参数应原样回传')
    }

    $base = @(Get-VaultSshBaseArguments)
    $joinedBase = $base -join ' '
    Assert-True ($joinedBase.Contains('-o BatchMode=yes')) '缺少 BatchMode=yes'
    Assert-True ($joinedBase.Contains('-o StrictHostKeyChecking=yes')) '缺少 StrictHostKeyChecking=yes'
    Assert-True ($joinedBase.Contains('-o HostKeyAlgorithms=ssh-ed25519')) '缺少 ed25519 算法限制'
    $remoteCommand = 'echo "a b"'
    $capture = @(Get-VaultSshCaptureArguments -SshHost 'test-alias' -RemoteCommand $remoteCommand)
    Assert-Equal 'test-alias' $capture[$capture.Count - 2] 'SSH 主机应在远端命令前'
    Assert-Equal $remoteCommand $capture[$capture.Count - 1] '远端命令应作为单个参数'
    $remoteRelative = 'lanlan-v1/backups/restaurant-20261216T101530Z-0123456789abcdef/restaurant.sqlite'
    $localPath = Join-Path $script:TestRoot 'local backup dir\file name.sqlite'
    $scp = @(Get-VaultScpArguments -SshHost 'test-alias' -RemoteRelativePath $remoteRelative -LocalPath $localPath)
    Assert-Equal ('test-alias:' + $remoteRelative) $scp[$scp.Count - 2] 'SCP 远端路径应为相对 HOME 路径'
    Assert-Equal $localPath $scp[$scp.Count - 1] 'SCP 本地路径应保持完整'
    Assert-True (($scp -join ' ').Contains('-o StrictHostKeyChecking=yes')) 'SCP 缺少严格主机校验'
    $si = New-VaultHiddenStartInfo -FilePath $script:PythonExe -Arguments 'x'
    Assert-True ($si.UseShellExecute -eq $false) '外部进程必须 UseShellExecute=false'
    Assert-True ($si.CreateNoWindow -eq $true) '外部进程必须 CreateNoWindow=true'
    if (-not [string]::IsNullOrWhiteSpace($env:SystemRoot)) {
      $builtinSsh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
      if (Test-Path -LiteralPath $builtinSsh -PathType Leaf) {
        Assert-Equal $builtinSsh (Get-VaultSshExePath) '应优先使用 Windows 自带 ssh.exe'
      }
      $builtinScp = Join-Path $env:SystemRoot 'System32\OpenSSH\scp.exe'
      if (Test-Path -LiteralPath $builtinScp -PathType Leaf) {
        Assert-Equal $builtinScp (Get-VaultScpExePath) '应优先使用 Windows 自带 scp.exe'
      }
    }

    $name = 'restaurant-20261216T101530Z-0123456789abcdef'
    $command = Get-VaultRemoteBackupScript -Name $name
    Assert-True (-not $command.Contains("`r")) '远端命令不能包含 CR'
    foreach ($token in @(
      'umask 077',
      '$HOME/lanlan-v1',
      'BACKUPS="$HOME/lanlan-v1/backups"',
      'mkdir -- "$DIR"',
      'chmod 700 -- "$DIR"',
      'chmod 600 -- "$SNAP"',
      ".backup 'restaurant.sqlite'",
      'PRAGMA integrity_check;',
      'PRAGMA foreign_key_check;',
      'sha256sum "$SNAP"',
      'trap cleanup EXIT',
      'rm -f -- "$DIR/restaurant.sqlite"',
      'rmdir -- "$DIR"'
    )) {
      Assert-True ($command.Contains($token)) ('远端脚本缺少约束: ' + $token)
    }
    Assert-True (-not $command.Contains('rm -rf')) '远端清理不得使用 rm -rf'
    Assert-True (-not $command.Contains('runtime.env')) '远端脚本不应读取 runtime.env'
    Assert-True (-not $command.Contains('LANLAN_')) '远端脚本不应读取业务密钥变量'
    Assert-Throws { Get-VaultRemoteBackupScript -Name '../bad' } '格式无效' '拒绝非法备份名'
    Assert-Throws { Get-VaultRemoteBackupScript -Name ($name + ';rm') } '格式无效' '拒绝追加命令的备份名'
    Assert-Equal ('lanlan-v1/backups/' + $name + '/restaurant.sqlite') (Get-VaultRemoteRelativePath -Name $name) '远端路径格式'
  }

  Test-Case 'Verify 正常备份与离线只读' {
    $caseRoot = New-TestCaseRoot
    $backupDir = Join-Path $caseRoot 'backup dir with space #1 %'
    [void][System.IO.Directory]::CreateDirectory($backupDir)
    $source = Join-Path $backupDir 'my backup #1.sqlite'
    New-FixtureDatabase -Path $source
    Set-TestSidecar -Path $source
    $beforeHash = Get-VaultFileSha256 -Path $source
    $beforeSidecar = Read-TextFile -Path ($source + '.sha256')
    $output = @(Invoke-VaultVerify -Source $source) -join "`n"
    Assert-True ($output.Contains('备份校验通过')) '应提示校验通过'
    Assert-Equal $beforeHash (Get-VaultFileSha256 -Path $source) 'Verify 不得修改源文件'
    Assert-Equal $beforeSidecar (Read-TextFile -Path ($source + '.sha256')) 'Verify 不得修改校验和文件'
    Assert-Equal 0 $script:SshCalls.Count 'Verify 不应调用 SSH'
    Assert-Equal 0 $script:ScpCalls.Count 'Verify 不应调用 SCP'
    Assert-True ($output -notmatch 'FAKE_') '输出不得包含数据库内容'
  }

  Test-Case 'Verify 拒绝缺失、不匹配与改坏的校验和' {
    $caseRoot = New-TestCaseRoot
    $dir = Join-Path $caseRoot 'verify cases'
    [void][System.IO.Directory]::CreateDirectory($dir)
    $noSidecar = Join-Path $dir 'no-sidecar.sqlite'
    New-FixtureDatabase -Path $noSidecar
    Assert-Throws { Invoke-VaultVerify -Source $noSidecar } '缺少配套校验和' '缺少 sidecar'
    $sidecarOnly = Join-Path $dir 'bad-sidecar.sqlite'
    New-FixtureDatabase -Path $sidecarOnly
    Write-NoBomFile -Path ($sidecarOnly + '.sha256') -Content ('not-a-hash  bad-sidecar.sqlite' + "`n")
    Assert-Throws { Invoke-VaultVerify -Source $sidecarOnly } '格式无效' '校验和格式非法'
    Write-NoBomFile -Path ($sidecarOnly + '.sha256') -Content ((Get-VaultFileSha256 -Path $sidecarOnly) + "`n" + (Get-VaultFileSha256 -Path $sidecarOnly) + "  bad-sidecar.sqlite`n")
    Assert-Throws { Invoke-VaultVerify -Source $sidecarOnly } '格式无效' '校验和多行'
    $renamedA = Join-Path $dir 'one.sqlite'
    $renamedB = Join-Path $dir 'two.sqlite'
    New-FixtureDatabase -Path $renamedA
    Set-TestSidecar -Path $renamedA
    [System.IO.File]::Move($renamedA, $renamedB)
    [System.IO.File]::Move($renamedA + '.sha256', $renamedB + '.sha256')
    Assert-Throws { Invoke-VaultVerify -Source $renamedB } '不匹配' 'sidecar 文件名不匹配'
    $tampered = Join-Path $dir 'tampered.sqlite'
    New-FixtureDatabase -Path $tampered
    Set-TestSidecar -Path $tampered
    $bytes = [System.IO.File]::ReadAllBytes($tampered)
    $bytes[0] = $bytes[0] -bxor 0xFF
    [System.IO.File]::WriteAllBytes($tampered, $bytes)
    Assert-Throws { Invoke-VaultVerify -Source $tampered } 'SHA-256 校验和不匹配' '内容被改坏'
    $upper = Join-Path $dir 'upper.sqlite'
    New-FixtureDatabase -Path $upper
    $upperHash = (Get-VaultFileSha256 -Path $upper).ToUpperInvariant()
    Write-NoBomFile -Path ($upper + '.sha256') -Content ($upperHash + '  upper.sqlite' + "`n")
    $null = @(Invoke-VaultVerify -Source $upper)
  }

  Test-Case 'Verify 拒绝损坏数据库、外键异常与缺表' {
    $caseRoot = New-TestCaseRoot
    $dir = Join-Path $caseRoot 'db checks'
    [void][System.IO.Directory]::CreateDirectory($dir)
    $garbage = Join-Path $dir 'garbage.sqlite'
    Write-NoBomFile -Path $garbage -Content 'not a sqlite database'
    Set-TestSidecar -Path $garbage
    Assert-Throws { Invoke-VaultVerify -Source $garbage } '完整性校验失败|无法打开数据库' '垃圾文件'
    $missing = Join-Path $dir 'missing-table.sqlite'
    New-FixtureDatabase -Path $missing
    Invoke-TestDbSql -Path $missing -Sql 'DROP TABLE photos;'
    Set-TestSidecar -Path $missing
    Assert-Throws { Invoke-VaultVerify -Source $missing } '必要表' '缺少 photos 表'
    $fkBad = Join-Path $dir 'bad-fk.sqlite'
    New-FixtureDatabase -Path $fkBad
    Invoke-TestDbSql -Path $fkBad -Sql "INSERT INTO photos (id, restaurant_id, mime, width, height, bytes, thumb, created_at) VALUES ('photo-2', 'rest-missing', 'image/jpeg', 1, 1, X'00', X'00', '2026-01-03T00:00:00.000Z');"
    Set-TestSidecar -Path $fkBad
    Assert-Throws { Invoke-VaultVerify -Source $fkBad } '外键' '外键损坏'
    Assert-Equal 0 $script:SshCalls.Count '上述校验不应访问 SSH'
  }

  Test-Case 'RestoreCopy 生成独立副本并清除会话与邀请码' {
    $caseRoot = New-TestCaseRoot
    $sourceDir = Join-Path $caseRoot 'source backup dir with space'
    [void][System.IO.Directory]::CreateDirectory($sourceDir)
    $source = Join-Path $sourceDir 'source backup.sqlite'
    New-FixtureDatabase -Path $source
    Set-TestSidecar -Path $source
    $beforeFacts = Get-TestDbFacts -Path $source
    $beforeHash = Get-VaultFileSha256 -Path $source
    $beforeSidecar = Read-TextFile -Path ($source + '.sha256')
    $restoreDir = Join-Path $caseRoot 'new isolated restore dir'
    $output = @(Invoke-VaultRestoreCopy -Source $source -Directory $restoreDir) -join "`n"
    Assert-True ($output.Contains('不替换服务数据库')) '应说明不替换服务数据库'
    Assert-True ($output -notmatch 'FAKE_') '输出不得包含数据库内容'
    Assert-True ([System.IO.Directory]::Exists($restoreDir)) '应创建隔离目录'
    $files = @([System.IO.Directory]::GetFiles($restoreDir))
    Assert-Equal 1 $files.Count '应只生成一个副本文件'
    $target = $files[0]
    Assert-True (-not [string]::Equals($target, $source, [System.StringComparison]::OrdinalIgnoreCase)) '副本不能覆盖源'
    Assert-Equal $beforeHash (Get-VaultFileSha256 -Path $source) '源备份不应被修改'
    Assert-Equal $beforeSidecar (Read-TextFile -Path ($source + '.sha256')) '源校验和不应被修改'
    Assert-True (-not (Test-Path -LiteralPath ($target + '.sha256'))) '恢复副本无需 sidecar'
    $afterFacts = Get-TestDbFacts -Path $target
    Assert-Equal 0 $afterFacts.sessions '恢复副本不得包含会话'
    Assert-Equal 0 $afterFacts.invites '恢复副本不得包含邀请码'
    Assert-Equal $beforeFacts.users $afterFacts.users '账号数量应保留'
    Assert-Equal $beforeFacts.restaurants $afterFacts.restaurants '餐厅数量应保留'
    Assert-Equal $beforeFacts.photos $afterFacts.photos '照片数量应保留'
    Assert-Equal $beforeFacts.idempotency $afterFacts.idempotency '幂等记录应保留'
    Assert-Equal $beforeFacts.username $afterFacts.username '账号名应保留'
    Assert-Equal $beforeFacts.password_hash $afterFacts.password_hash '账号密码哈希应保留'
    Assert-Equal $beforeFacts.doc $afterFacts.doc '菜谱/餐厅数据应保留'
    Assert-Equal $beforeFacts.photo_hex $afterFacts.photo_hex '照片数据应保留'
    Assert-Equal $beforeFacts.photo_thumb_hex $afterFacts.photo_thumb_hex '缩略图应保留'
    Assert-Equal 'ok' $afterFacts.integrity '恢复副本完整性'
    Assert-True ($afterFacts.username -eq 'lanlan') '固定账号应存在'
    $targetBytes = [System.IO.File]::ReadAllBytes($target)
    $targetLatin = [System.Text.Encoding]::GetEncoding(28591).GetString($targetBytes)
    Assert-True (-not $targetLatin.Contains('FAKE_SESSION_TOKEN_HASH_SECRET')) '恢复副本文件中不得残留会话令牌哈希'
    Assert-True (-not $targetLatin.Contains('FAKE_INVITE_SECRET_123')) '恢复副本文件中不得残留邀请码'
    Assert-True ($targetLatin.Contains('FAKE_PASSWORD_HASH_SECRET')) '恢复副本应保留账号'
    Assert-True ($targetLatin.Contains('Test Restaurant')) '恢复副本应保留餐厅数据'
    Assert-Equal 0 $script:SshCalls.Count 'RestoreCopy 不应调用 SSH'
    Assert-Equal 0 $script:ScpCalls.Count 'RestoreCopy 不应调用 SCP'
    $firstTargetHash = Get-VaultFileSha256 -Path $target
    $null = @(Invoke-VaultRestoreCopy -Source $source -Directory $restoreDir)
    $filesAfter = @([System.IO.Directory]::GetFiles($restoreDir))
    Assert-Equal 2 $filesAfter.Count '重复恢复应生成新文件而非覆盖'
    Assert-Equal $firstTargetHash (Get-VaultFileSha256 -Path $target) '首次恢复副本不应被覆盖'
  }

  Test-Case 'RestoreCopy 拒绝覆盖已有目标、源文件与真实库目录' {
    $caseRoot = New-TestCaseRoot
    $sourceDir = Join-Path $caseRoot 'restore guards source'
    [void][System.IO.Directory]::CreateDirectory($sourceDir)
    $noSidecar = Join-Path $sourceDir 'no-sidecar.sqlite'
    New-FixtureDatabase -Path $noSidecar
    $notCreatedDir = Join-Path $caseRoot 'not-created restore dir'
    Assert-Throws { Invoke-VaultRestoreCopy -Source $noSidecar -Directory $notCreatedDir } '缺少配套校验和' '源无校验和应拒绝'
    Assert-True (-not [System.IO.Directory]::Exists($notCreatedDir)) '源校验失败不应创建恢复目录'
    $source = Join-Path $sourceDir 'valid-source.sqlite'
    New-FixtureDatabase -Path $source
    Set-TestSidecar -Path $source
    $sourceHash = Get-VaultFileSha256 -Path $source
    $fixedName = 'lanlan-restore-20261216T101530Z-0123456789abcdef.sqlite'
    $existingTarget = Join-Path $sourceDir $fixedName
    Write-NoBomFile -Path $existingTarget -Content 'KEEP-EXISTING'
    $script:FixedVaultName = $fixedName
    try {
      Assert-Throws { Invoke-VaultRestoreCopy -Source $source -Directory $sourceDir } '已存在，拒绝覆盖' '已有目标应拒绝'
      Assert-Equal 'KEEP-EXISTING' (Read-TextFile -Path $existingTarget) '已有目标不应被改动'
    } finally {
      $script:FixedVaultName = $null
    }
    $sameSource = Join-Path $sourceDir $fixedName
    [System.IO.File]::Delete($sameSource)
    [System.IO.File]::Delete($existingTarget)
    $script:FixedVaultName = $fixedName
    try {
      [System.IO.File]::Copy($script:FixtureTemplate, $sameSource, $true)
      Set-TestSidecar -Path $sameSource
      $sameHash = Get-VaultFileSha256 -Path $sameSource
      Assert-Throws { Invoke-VaultRestoreCopy -Source $sameSource -Directory $sourceDir } '不能与源备份相同' '目标等于源应拒绝'
      Assert-Equal $sameHash (Get-VaultFileSha256 -Path $sameSource) '源文件不应被改动'
    } finally {
      $script:FixedVaultName = $null
    }
    $liveDir = Join-Path $caseRoot 'live data dir'
    [void][System.IO.Directory]::CreateDirectory($liveDir)
    $script:FakeProtectedPaths = @(Join-Path $liveDir 'restaurant.sqlite')
    try {
      Assert-Throws { Invoke-VaultRestoreCopy -Source $source -Directory $liveDir } '真实服务数据库目录' '真实库目录应拒绝'
      Assert-Equal 0 @([System.IO.Directory]::GetFiles($liveDir)).Count '真实库目录不得新增文件'
    } finally {
      $script:FakeProtectedPaths = $null
    }
    Assert-Equal $sourceHash (Get-VaultFileSha256 -Path $source) '源备份应保持不变'
    $defaultPaths = @(& $script:RealProtectedPaths)
    Assert-True ($defaultPaths.Count -ge 2) '应列出受保护的真实数据库路径'
    Assert-True (($defaultPaths -join '|').Contains('lanlan.sqlite')) '受保护路径应包含本机服务库'
    Assert-True (($defaultPaths -join '|').Contains('restaurant.sqlite')) '受保护路径应包含远端服务库'
  }

  Test-Case 'Backup 正常流程、路径含空格与重复不覆盖' {
    $caseRoot = New-TestCaseRoot
    $localDir = Join-Path $caseRoot 'local backups with space'
    [void][System.IO.Directory]::CreateDirectory($localDir)
    $sentinel = Join-Path $localDir 'keep me.txt'
    Write-NoBomFile -Path $sentinel -Content 'KEEP-ME'
    $output1 = @(Invoke-VaultBackup -SshHost 'test-alias' -Directory $localDir) -join "`n"
    Assert-True ($output1.Contains('离机备份完成')) '应提示备份完成'
    Assert-True ($output1 -notmatch 'FAKE_') '输出不得包含数据库内容'
    Assert-Equal 1 $script:SshCalls.Count '应调用一次 SSH'
    Assert-Equal 1 $script:ScpCalls.Count '应调用一次 SCP'
    Assert-Equal 'test-alias' $script:SshCalls[0].SshHost 'SSH 主机别名应传入'
    Assert-True ($script:SshCalls[0].RemoteCommand.Contains('umask 077')) 'SSH 应发送安全远端脚本'
    Assert-True (-not $script:SshCalls[0].RemoteCommand.Contains("`r")) 'SSH 远端命令不得含 CR'
    Assert-True ($script:SshCalls[0].RemoteCommand -notmatch 'FAKE_') '远端命令不得含数据库内容或密钥'
    Assert-Equal 'test-alias' $script:ScpCalls[0].SshHost 'SCP 主机别名应传入'
    Assert-True ($script:ScpCalls[0].LocalPath.Contains('local backups with space')) 'SCP 本地临时路径应含空格'
    Assert-True ($script:ScpCalls[0].LocalPath.EndsWith('.part')) 'SCP 应先写临时文件'
    $sqlites = @([System.IO.Directory]::GetFiles($localDir, 'restaurant-*.sqlite'))
    Assert-Equal 1 $sqlites.Count '应生成一个备份文件'
    $first = $sqlites[0]
    $firstSidecar = $first + '.sha256'
    Assert-True (Test-Path -LiteralPath $firstSidecar -PathType Leaf) '应生成配套 .sha256'
    $firstHash = Get-VaultFileSha256 -Path $first
    $sidecarRaw = Read-TextFile -Path $firstSidecar
    Assert-Equal ($firstHash + '  ' + [System.IO.Path]::GetFileName($first) + "`n") $sidecarRaw 'sidecar 格式应为 sha256sum 兼容'
    Assert-Equal 'KEEP-ME' (Read-TextFile -Path $sentinel) '原有文件不应被改动'
    Assert-Equal 0 @([System.IO.Directory]::GetFiles($localDir, '*.part')).Count '不应残留临时文件'
    $remoteSnapshot = Join-Path $script:LastRemoteDir 'restaurant.sqlite'
    Assert-True (Test-Path -LiteralPath $remoteSnapshot -PathType Leaf) '远端已验证备份应保留'
    Assert-Equal $firstHash (Get-VaultFileSha256 -Path $remoteSnapshot) '本地与远端快照哈希应一致'
    $localName = [System.IO.Path]::GetFileNameWithoutExtension($first)
    Assert-Equal ('lanlan-v1/backups/' + $localName + '/restaurant.sqlite') $script:ScpCalls[0].RemoteRelativePath 'SCP 应拉取本次远端快照'
    Assert-True ($script:ScpCalls[0].RemoteRelativePath -notmatch '\\') 'SCP 远端路径应使用正斜杠'
    $verifyOutput = @(Invoke-VaultVerify -Source $first) -join "`n"
    Assert-True ($verifyOutput.Contains('备份校验通过')) '新备份应通过 Verify'
    Assert-Equal 1 $script:SshCalls.Count 'Verify 不应额外调用 SSH（仅一次备份）'
    $firstSidecarRaw = Read-TextFile -Path $firstSidecar
    $output2 = @(Invoke-VaultBackup -SshHost 'test-alias' -Directory $localDir) -join "`n"
    Assert-True ($output2.Contains('离机备份完成')) '重复备份应成功'
    $sqlites2 = @([System.IO.Directory]::GetFiles($localDir, 'restaurant-*.sqlite'))
    Assert-Equal 2 $sqlites2.Count '重复备份应生成新文件'
    Assert-Equal 2 @([System.IO.Directory]::GetFiles($localDir, 'restaurant-*.sqlite.sha256')).Count '重复备份应生成新 sidecar'
    Assert-True ($sqlites2 -contains $first) '首次备份应保留'
    Assert-Equal $firstHash (Get-VaultFileSha256 -Path $first) '首次备份内容不应被覆盖'
    Assert-Equal $firstSidecarRaw (Read-TextFile -Path $firstSidecar) '首次校验和不应被覆盖'
    Assert-Equal 2 $script:SshCalls.Count '重复备份应再调用一次 SSH'
    $other = @($sqlites2 | Where-Object { $_ -ne $first })[0]
    Assert-True ((@(Invoke-VaultVerify -Source $other) -join "`n").Contains('备份校验通过')) '第二次备份应通过 Verify'
  }

  Test-Case 'Backup 异常时明确报错且不污染已有数据' {
    $caseRoot = New-TestCaseRoot
    $newDir = Join-Path $caseRoot 'new failing dir'
    $script:SshBehavior = 'throw'
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $newDir } '远端备份失败' 'SSH 失败应报错'
    Assert-True (-not [System.IO.Directory]::Exists($newDir)) '失败时自建空目录应清理'
    Assert-Equal 0 $script:ScpCalls.Count 'SSH 失败不应调用 SCP'

    $existingDir = Join-Path $caseRoot 'existing failing dir'
    [void][System.IO.Directory]::CreateDirectory($existingDir)
    $sentinel = Join-Path $existingDir 'keep.txt'
    Write-NoBomFile -Path $sentinel -Content 'KEEP'
    $script:SshBehavior = 'throw'
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $existingDir } '远端备份失败' '已有目录失败应报错'
    Assert-Equal 'KEEP' (Read-TextFile -Path $sentinel) '已有文件应保留'
    Assert-Equal 1 @([System.IO.Directory]::GetFiles($existingDir)).Count '已有目录不得残留临时文件'

    $badHashDir = Join-Path $caseRoot 'bad hash dir'
    [void][System.IO.Directory]::CreateDirectory($badHashDir)
    $script:SshBehavior = 'badhash'
    $scpBefore = $script:ScpCalls.Count
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $badHashDir } 'SHA-256 无效' '非法远端哈希应拒绝'
    Assert-Equal $scpBefore $script:ScpCalls.Count '非法哈希不应调用 SCP'
    Assert-Equal 0 @([System.IO.Directory]::GetFiles($badHashDir)).Count '非法哈希不应留下文件'

    $partialDir = Join-Path $caseRoot 'partial scp dir'
    [void][System.IO.Directory]::CreateDirectory($partialDir)
    $script:SshBehavior = 'ok'
    $script:ScpBehavior = 'partial'
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $partialDir } '下载备份失败' '部分下载失败应报错'
    Assert-Equal 0 @([System.IO.Directory]::GetFiles($partialDir)).Count '部分下载失败应清理临时文件'
    Assert-True (Test-Path -LiteralPath (Join-Path $script:LastRemoteDir 'restaurant.sqlite')) '远端已验证备份可保留'

    $tamperDir = Join-Path $caseRoot 'tampered scp dir'
    [void][System.IO.Directory]::CreateDirectory($tamperDir)
    $script:ScpBehavior = 'tamper'
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $tamperDir } 'SHA-256 与远端不一致' '下载内容被改坏应拒绝'
    Assert-Equal 0 @([System.IO.Directory]::GetFiles($tamperDir)).Count '哈希不一致不得落盘'

    $corruptDir = Join-Path $caseRoot 'corrupt sqlite dir'
    [void][System.IO.Directory]::CreateDirectory($corruptDir)
    $script:SshBehavior = 'corrupt'
    $script:ScpBehavior = 'ok'
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $corruptDir } '完整性校验失败|无法打开数据库' '损坏数据库应拒绝'
    Assert-Equal 0 @([System.IO.Directory]::GetFiles($corruptDir)).Count '损坏数据库不得落盘'

    $residueDir = Join-Path $caseRoot 'residue dir'
    [void][System.IO.Directory]::CreateDirectory($residueDir)
    $otherPart = Join-Path $residueDir '.vault-unrelated.part'
    Write-NoBomFile -Path $otherPart -Content 'UNRELATED'
    $script:SshBehavior = 'ok'
    $script:ScpBehavior = 'partial'
    Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $residueDir } '下载备份失败' '残留场景应报错'
    Assert-Equal 'UNRELATED' (Read-TextFile -Path $otherPart) '只清理本次临时文件，不删除其他残留'

    $collisionDir = Join-Path $caseRoot 'collision dir'
    [void][System.IO.Directory]::CreateDirectory($collisionDir)
    $fixedBackupName = 'restaurant-20261216T101530Z-0123456789abcdef'
    $fixedTarget = Join-Path $collisionDir ($fixedBackupName + '.sqlite')
    Write-NoBomFile -Path $fixedTarget -Content 'KEEP-TARGET'
    $script:FixedVaultName = $fixedBackupName
    try {
      $sshBefore = $script:SshCalls.Count
      Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $collisionDir } '已存在，拒绝覆盖' '目标已存在应拒绝'
      Assert-Equal $sshBefore $script:SshCalls.Count '目标冲突不应访问远端'
      Assert-Equal 'KEEP-TARGET' (Read-TextFile -Path $fixedTarget) '已有目标不应被覆盖'
      Assert-Equal 1 @([System.IO.Directory]::GetFiles($collisionDir)).Count '目标冲突不得残留临时文件'
    } finally {
      $script:FixedVaultName = $null
    }

    $sidecarCollisionDir = Join-Path $caseRoot 'sidecar collision dir'
    [void][System.IO.Directory]::CreateDirectory($sidecarCollisionDir)
    $fixedSidecar = Join-Path $sidecarCollisionDir ($fixedBackupName + '.sqlite.sha256')
    Write-NoBomFile -Path $fixedSidecar -Content 'KEEP-SIDECAR'
    $script:FixedVaultName = $fixedBackupName
    try {
      Assert-Throws { Invoke-VaultBackup -SshHost 'test-alias' -Directory $sidecarCollisionDir } '已存在，拒绝覆盖' 'sidecar 已存在应拒绝'
      Assert-Equal 'KEEP-SIDECAR' (Read-TextFile -Path $fixedSidecar) '已有 sidecar 不应被覆盖'
    } finally {
      $script:FixedVaultName = $null
    }
  }

  if ($null -ne $script:BashExe) {
    Test-Case '远端脚本在隔离 HOME 中执行、校验与失败清理' {
      $caseRoot = New-TestCaseRoot -Label 'remote bash'
      $remoteHome = Join-Path $caseRoot 'remote home with space'
      $dataDir = Join-Path $remoteHome 'lanlan-v1\data'
      [void][System.IO.Directory]::CreateDirectory($dataDir)
      $remoteDb = Join-Path $dataDir 'restaurant.sqlite'
      New-FixtureDatabase -Path $remoteDb
      $mockBin = Join-Path $caseRoot 'mock bin'
      [void][System.IO.Directory]::CreateDirectory($mockBin)
      $stubPath = Join-Path $mockBin 'sqlite3'
      $pyStubPath = Join-Path $mockBin 'sqlite_stub.py'
      $sqliteStub = @'
#!/bin/sh
DB="$1"
case "$DB" in
  /*) DB=$(cygpath -w "$DB") ;;
esac
exec "$VAULT_TEST_PY" "$VAULT_TEST_SQLITE_STUB" "$DB" "$2"
'@
      Write-NoBomFile -Path $stubPath -Content ($sqliteStub.Replace("`r`n", "`n"))
      $pyStub = @'
import os, sqlite3, sys
dbpath, sql = sys.argv[1], sys.argv[2]
if sql.startswith('.backup'):
    dest = sql.split("'")[1]
    src = sqlite3.connect(dbpath)
    dst = sqlite3.connect(dest)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
elif sql.strip().upper().startswith('PRAGMA JOURNAL_MODE'):
    db = sqlite3.connect(dbpath)
    row = db.execute(sql).fetchone()
    if row:
        print(row[0])
    db.close()
elif 'INTEGRITY_CHECK' in sql.upper():
    if os.environ.get('VAULT_TEST_BAD_INTEGRITY') == '1':
        print('bad')
    else:
        db = sqlite3.connect(dbpath)
        for row in db.execute(sql).fetchall():
            print(row[0])
        db.close()
elif 'FOREIGN_KEY_CHECK' in sql.upper():
    if os.environ.get('VAULT_TEST_BAD_FK') == '1':
        print('photos|1|restaurants|1|')
    else:
        db = sqlite3.connect(dbpath)
        for row in db.execute(sql).fetchall():
            print('|'.join(str(col) for col in row))
        db.close()
else:
    sys.exit(2)
'@
      Write-NoBomFile -Path $pyStubPath -Content ($pyStub.Replace("`r`n", "`n"))
      $script:RemoteBashState = [pscustomobject]@{
        BashExe = $script:BashExe
        HomePath = $remoteHome
        MockBin = $mockBin
        PyStubPath = $pyStubPath
        StubPath = $stubPath
      }
      $chmodResult = Invoke-TestBash -ScriptText 'chmod +x -- "$VAULT_TEST_CHMOD"' -Environment @{ VAULT_TEST_CHMOD = (ConvertTo-TestMsysPath -Path $stubPath) }
      Assert-Equal 0 $chmodResult.ExitCode ('测试桩应可执行: ' + $chmodResult.StdErr)

      $name1 = 'restaurant-20261216T101530Z-aaaaaaaaaaaaaaaa'
      $remoteScript1 = Get-VaultRemoteBackupScript -Name $name1
      $result1 = Invoke-TestBash -ScriptText $remoteScript1
      Assert-Equal 0 $result1.ExitCode ('远端脚本应成功: ' + $result1.StdErr)
      $snapshot1 = [System.IO.Path]::Combine($remoteHome, 'lanlan-v1', 'backups', $name1, 'restaurant.sqlite')
      Assert-True (Test-Path -LiteralPath $snapshot1 -PathType Leaf) '远端应生成快照'
      $expectedHash1 = Get-VaultFileSha256 -Path $snapshot1
      Assert-Equal $expectedHash1 $result1.StdOut.Trim() '远端输出应为快照 SHA-256'
      Assert-Equal 1 @([System.IO.Directory]::GetFiles([System.IO.Path]::GetDirectoryName($snapshot1))).Count '远端目录只应保留 sqlite'
      Test-VaultSqliteDatabase -Path $snapshot1

      $sentinel = Join-Path $remoteHome 'lanlan-v1\backups\keep.txt'
      Write-NoBomFile -Path $sentinel -Content 'KEEP-REMOTE'
      $name2 = 'restaurant-20261216T101531Z-bbbbbbbbbbbbbbbb'
      $badIntegrity = Invoke-TestBash -ScriptText (Get-VaultRemoteBackupScript -Name $name2) -Environment @{ VAULT_TEST_BAD_INTEGRITY = '1' }
      Assert-True ($badIntegrity.ExitCode -ne 0) '完整性失败应返回非零'
      Assert-True ($badIntegrity.StdErr.Contains('VAULT_REMOTE_FAIL:INTEGRITY')) '应报告 INTEGRITY 失败'
      Assert-True (-not (Test-Path -LiteralPath ([System.IO.Path]::Combine($remoteHome, 'lanlan-v1', 'backups', $name2)))) '失败的远端新目录应清理'
      Assert-Equal 'KEEP-REMOTE' (Read-TextFile -Path $sentinel) '远端已有文件不应被清理'
      $name3 = 'restaurant-20261216T101532Z-cccccccccccccccc'
      $badFk = Invoke-TestBash -ScriptText (Get-VaultRemoteBackupScript -Name $name3) -Environment @{ VAULT_TEST_BAD_FK = '1' }
      Assert-True ($badFk.ExitCode -ne 0) '外键失败应返回非零'
      Assert-True ($badFk.StdErr.Contains('VAULT_REMOTE_FAIL:FOREIGN_KEY')) '应报告 FOREIGN_KEY 失败'
      Assert-True (-not (Test-Path -LiteralPath ([System.IO.Path]::Combine($remoteHome, 'lanlan-v1', 'backups', $name3)))) '外键失败目录应清理'

      $collideName = 'restaurant-20261216T101533Z-dddddddddddddddd'
      $collideDir = [System.IO.Path]::Combine($remoteHome, 'lanlan-v1', 'backups', $collideName)
      [void][System.IO.Directory]::CreateDirectory($collideDir)
      $collideSentinel = Join-Path $collideDir 'keep.txt'
      Write-NoBomFile -Path $collideSentinel -Content 'KEEP-COLLIDE'
      $collide = Invoke-TestBash -ScriptText (Get-VaultRemoteBackupScript -Name $collideName)
      Assert-True ($collide.ExitCode -ne 0) '重名目录应拒绝'
      Assert-True ($collide.StdErr.Contains('VAULT_REMOTE_FAIL:DIR_CREATE')) '应报告 DIR_CREATE'
      Assert-Equal 'KEEP-COLLIDE' (Read-TextFile -Path $collideSentinel) '重名目录已有内容不得被清理'
      Assert-Equal 1 @([System.IO.Directory]::GetFiles($collideDir)).Count '重名目录不得新增文件'

      $missingHome = Join-Path $caseRoot 'missing db home'
      [void][System.IO.Directory]::CreateDirectory((Join-Path $missingHome 'lanlan-v1\data'))
      $oldHome = $script:RemoteBashState.HomePath
      try {
        $script:RemoteBashState.HomePath = $missingHome
        $missingResult = Invoke-TestBash -ScriptText (Get-VaultRemoteBackupScript -Name 'restaurant-20261216T101534Z-eeeeeeeeeeeeeeee')
      } finally {
        $script:RemoteBashState.HomePath = $oldHome
      }
      Assert-True ($missingResult.ExitCode -ne 0) '缺少数据库应拒绝'
      Assert-True ($missingResult.StdErr.Contains('VAULT_REMOTE_FAIL:DB')) '应报告 DB 失败'
      Assert-True (-not (Test-Path -LiteralPath (Join-Path $missingHome 'lanlan-v1\backups'))) '缺少数据库不应创建备份目录'
    }
  } else {
    Write-Output 'SKIP 远端脚本隔离执行（未找到 Git Bash）'
  }

  Test-Case 'CLI 参数入口与退出码' {
    $caseRoot = New-TestCaseRoot
    $dir = Join-Path $caseRoot 'cli dir with space'
    [void][System.IO.Directory]::CreateDirectory($dir)
    $source = Join-Path $dir 'cli backup.sqlite'
    New-FixtureDatabase -Path $source
    Set-TestSidecar -Path $source
    $scriptPath = Join-Path $PSScriptRoot 'vault.ps1'
    $psCommand = Get-Command powershell.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $psCommand) {
      $exe = [string]$psCommand.Source
      $verifyOk = Invoke-VaultProcess -FilePath $exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath, '-Action', 'Verify', '-Source', $source) -TimeoutMilliseconds 60000
      Assert-Equal 0 $verifyOk.ExitCode 'CLI Verify 正常应退出 0'
      $restoreDir = Join-Path $caseRoot 'cli restore dir'
      $restoreOk = Invoke-VaultProcess -FilePath $exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath, '-Action', 'RestoreCopy', '-Source', $source, '-Directory', $restoreDir) -TimeoutMilliseconds 60000
      Assert-Equal 0 $restoreOk.ExitCode 'CLI RestoreCopy 正常应退出 0'
      $targets = @([System.IO.Directory]::GetFiles($restoreDir))
      Assert-Equal 1 $targets.Count 'CLI RestoreCopy 应生成一个文件'
      Assert-Equal 0 (Get-TestDbFacts -Path $targets[0]).sessions 'CLI 恢复副本应无会话'
      $verifyMissing = Invoke-VaultProcess -FilePath $exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath, '-Action', 'Verify', '-Source', (Join-Path $dir 'missing.sqlite')) -TimeoutMilliseconds 60000
      Assert-True ($verifyMissing.ExitCode -ne 0) 'CLI Verify 缺失文件应非零退出'
      Assert-True (-not [string]::IsNullOrWhiteSpace($verifyMissing.StdErr)) 'CLI 失败应输出错误信息'
      $badAction = Invoke-VaultProcess -FilePath $exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath, '-Action', 'Nope') -TimeoutMilliseconds 60000
      Assert-True ($badAction.ExitCode -ne 0) 'CLI 未知 Action 应非零退出'
      $noAction = Invoke-VaultProcess -FilePath $exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath) -TimeoutMilliseconds 60000
      Assert-True ($noAction.ExitCode -ne 0) 'CLI 缺少 Action 应非零退出'
      $badHost = Invoke-VaultProcess -FilePath $exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath, '-Action', 'Backup', '-SshHost', '-oProxyCommand=bad', '-Directory', $dir) -TimeoutMilliseconds 60000
      Assert-True ($badHost.ExitCode -ne 0) 'CLI 非法 SshHost 应非零退出'
    }
  }
} finally {
  $tempRoot = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd([char[]]"\/")
  $fullRoot = [System.IO.Path]::GetFullPath($script:TestRoot)
  if ($fullRoot.StartsWith($tempRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase) -and
      [System.IO.Path]::GetFileName($fullRoot) -like 'lanlan vault selftest *') {
    try {
      if ([System.IO.Directory]::Exists($fullRoot)) {
        [System.IO.Directory]::Delete($fullRoot, $true)
      }
    } catch {}
  }
}

Write-Output ('自测结果: ' + $script:Passed + ' 通过, ' + $script:Failed + ' 失败')
if ($script:Failed -gt 0) {
  exit 1
}
exit 0
