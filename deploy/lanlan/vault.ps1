param(
  [string]$Action,
  [string]$SshHost,
  [string]$Directory,
  [string]$Source
)

$script:VaultPythonExe = $null

function Assert-VaultSshHost {
  param([string]$Value)
  if ([string]::IsNullOrWhiteSpace($Value)) {
    throw '缺少 -SshHost 参数'
  }
  if ($Value -notmatch '\A[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}\z') {
    throw 'SshHost 参数格式无效'
  }
}

function Assert-VaultBackupName {
  param([string]$Name)
  if ($Name -notmatch '\Arestaurant-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{16}\z') {
    throw '备份名称格式无效'
  }
}

function Assert-VaultRestoreName {
  param([string]$Name)
  if ($Name -notmatch '\Alanlan-restore-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{16}\.sqlite\z') {
    throw '恢复副本名称格式无效'
  }
}

function Format-VaultArgument {
  param([string]$Arg)
  if ($null -eq $Arg) { $Arg = '' }
  if ($Arg.Length -eq 0) { return '""' }
  if ($Arg -notmatch '[\s"]') { return $Arg }
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append([char]'"')
  $slashes = 0
  for ($i = 0; $i -lt $Arg.Length; $i++) {
    $ch = $Arg[$i]
    if ($ch -eq '\') {
      $slashes += 1
    } elseif ($ch -eq '"') {
      if ($slashes -gt 0) {
        [void]$builder.Append([char]'\', $slashes * 2)
        $slashes = 0
      }
      [void]$builder.Append([char]'\')
      [void]$builder.Append([char]'"')
    } else {
      if ($slashes -gt 0) {
        [void]$builder.Append([char]'\', $slashes)
        $slashes = 0
      }
      [void]$builder.Append($ch)
    }
  }
  if ($slashes -gt 0) {
    [void]$builder.Append([char]'\', $slashes * 2)
  }
  [void]$builder.Append([char]'"')
  return $builder.ToString()
}

function Format-VaultArgumentList {
  param([string[]]$ArgumentList)
  $parts = @()
  foreach ($arg in $ArgumentList) {
    $parts += (Format-VaultArgument -Arg $arg)
  }
  return ($parts -join ' ')
}

function New-VaultHiddenStartInfo {
  param([string]$FilePath, [string]$Arguments)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $FilePath
  $psi.Arguments = $Arguments
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  return $psi
}

function Invoke-VaultProcess {
  param(
    [string]$FilePath,
    [string[]]$ArgumentList,
    [string]$InputText = '',
    [int]$TimeoutMilliseconds = 60000,
    [string]$TimeoutMessage = '外部进程执行超时'
  )
  $psi = New-VaultHiddenStartInfo -FilePath $FilePath -Arguments (Format-VaultArgumentList -ArgumentList $ArgumentList)
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $process = $null
  try {
    $process = [System.Diagnostics.Process]::Start($psi)
    if ($null -eq $process) {
      throw '无法启动外部进程'
    }
    $outTask = $process.StandardOutput.ReadToEndAsync()
    $errTask = $process.StandardError.ReadToEndAsync()
    try {
      if (-not [string]::IsNullOrEmpty($InputText)) {
        $process.StandardInput.Write($InputText)
      }
    } catch {
      try { $process.Kill() } catch {}
      throw '写入子进程输入失败'
    } finally {
      try { $process.StandardInput.Close() } catch {}
    }
    if (-not $process.WaitForExit($TimeoutMilliseconds)) {
      try { $process.Kill() } catch {}
      throw $TimeoutMessage
    }
    $process.WaitForExit()
    return [pscustomobject]@{
      ExitCode = [int]$process.ExitCode
      StdOut = [string]$outTask.Result
      StdErr = [string]$errTask.Result
    }
  } finally {
    if ($null -ne $process) {
      try { $process.Dispose() } catch {}
    }
  }
}

function Get-VaultOpenSshExePath {
  param([string]$ExeName)
  if (-not [string]::IsNullOrWhiteSpace($env:SystemRoot)) {
    $builtin = Join-Path $env:SystemRoot ('System32\OpenSSH\' + $ExeName)
    if (Test-Path -LiteralPath $builtin -PathType Leaf) {
      return $builtin
    }
  }
  $command = Get-Command $ExeName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $command) {
    throw "未找到本机 $ExeName"
  }
  return [string]$command.Source
}

function Get-VaultSshExePath {
  return (Get-VaultOpenSshExePath -ExeName 'ssh.exe')
}

function Get-VaultScpExePath {
  return (Get-VaultOpenSshExePath -ExeName 'scp.exe')
}

function Get-VaultSshBaseArguments {
  return @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlgorithms=ssh-ed25519')
}

function Get-VaultSshCaptureArguments {
  param([string]$SshHost, [string]$RemoteCommand)
  Assert-VaultSshHost -Value $SshHost
  $list = @()
  $list += Get-VaultSshBaseArguments
  $list += @($SshHost, $RemoteCommand)
  return $list
}

function Get-VaultScpArguments {
  param([string]$SshHost, [string]$RemoteRelativePath, [string]$LocalPath)
  Assert-VaultSshHost -Value $SshHost
  $list = @()
  $list += Get-VaultSshBaseArguments
  $list += @(($SshHost + ':' + $RemoteRelativePath), $LocalPath)
  return $list
}

function Get-VaultRemoteRelativePath {
  param([string]$Name)
  Assert-VaultBackupName -Name $Name
  return ('lanlan-v1/backups/' + $Name + '/restaurant.sqlite')
}

function Get-VaultRemoteBackupScript {
  param([string]$Name)
  Assert-VaultBackupName -Name $Name
  $template = @'
umask 077
set -u
ROOT="$HOME/lanlan-v1"
BACKUPS="$HOME/lanlan-v1/backups"
DB="$HOME/lanlan-v1/data/restaurant.sqlite"
DIR=""
CREATED=0
KEEP=0
fail() {
  printf 'VAULT_REMOTE_FAIL:%s\n' "$1" >&2
  exit 1
}
cleanup() {
  rc=$?
  if [ "$KEEP" != 1 ] && [ "$CREATED" = 1 ]; then
    rm -f -- "$DIR/restaurant.sqlite" "$DIR/restaurant.sqlite-journal" "$DIR/restaurant.sqlite-wal" "$DIR/restaurant.sqlite-shm" 2>/dev/null || true
    rmdir -- "$DIR" 2>/dev/null || true
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
[ -n "${HOME:-}" ] || fail HOME
[ -d "$ROOT" ] && [ ! -L "$ROOT" ] || fail ROOT
[ -f "$DB" ] && [ ! -L "$DB" ] && [ -r "$DB" ] || fail DB
[ ! -L "$BACKUPS" ] || fail BACKUPS_LINK
if [ ! -e "$BACKUPS" ]; then
  mkdir -- "$BACKUPS" 2>/dev/null || fail BACKUPS_CREATE
elif [ ! -d "$BACKUPS" ]; then
  fail BACKUPS_NOT_DIR
fi
chmod 700 -- "$BACKUPS" 2>/dev/null || fail BACKUPS_MODE
DIR="$BACKUPS/__VAULT_DIR_NAME__"
mkdir -- "$DIR" 2>/dev/null || fail DIR_CREATE
CREATED=1
chmod 700 -- "$DIR" 2>/dev/null || fail DIR_MODE
SNAP="$DIR/restaurant.sqlite"
cd -- "$DIR" 2>/dev/null || fail CD
sqlite3 "$DB" ".backup 'restaurant.sqlite'" >/dev/null 2>&1 || fail SNAPSHOT
[ -f "$SNAP" ] && [ ! -L "$SNAP" ] || fail SNAPSHOT_FILE
chmod 600 -- "$SNAP" 2>/dev/null || fail SNAP_MODE
sqlite3 "$SNAP" "PRAGMA journal_mode = DELETE;" >/dev/null 2>&1 || fail NORMALIZE
INTEG=$(sqlite3 "$SNAP" "PRAGMA integrity_check;" 2>/dev/null) || fail INTEGRITY
[ "$INTEG" = "ok" ] || fail INTEGRITY
FK=$(sqlite3 "$SNAP" "PRAGMA foreign_key_check;" 2>/dev/null) || fail FOREIGN_KEY
[ -z "$FK" ] || fail FOREIGN_KEY
[ ! -e "$SNAP-wal" ] && [ ! -e "$SNAP-shm" ] && [ ! -e "$SNAP-journal" ] || fail SIDECAR
HASH_OUT=$(sha256sum "$SNAP" 2>/dev/null) || fail SHA256
HASH=${HASH_OUT%% *}
printf '%s\n' "$HASH" | grep -Eq '^[0-9a-f]{64}$' || fail SHA256
KEEP=1
trap - EXIT HUP INT TERM
printf '%s\n' "$HASH"
exit 0
'@
  return $template.Replace("`r`n", "`n").Replace('__VAULT_DIR_NAME__', $Name)
}

function Get-VaultRemoteFailureCode {
  param([string]$Text)
  if ($null -eq $Text) { return '' }
  $match = [regex]::Match($Text, 'VAULT_REMOTE_FAIL:([A-Z_]+)')
  if ($match.Success) { return $match.Groups[1].Value }
  return ''
}

function Invoke-VaultSshCapture {
  param([string]$SshHost, [string]$RemoteCommand)
  $sshExe = Get-VaultSshExePath
  $argumentList = Get-VaultSshCaptureArguments -SshHost $SshHost -RemoteCommand $RemoteCommand
  $result = Invoke-VaultProcess -FilePath $sshExe -ArgumentList $argumentList -TimeoutMilliseconds 180000 -TimeoutMessage '远端备份执行超时'
  if ($result.ExitCode -ne 0) {
    $code = Get-VaultRemoteFailureCode -Text $result.StdErr
    if ($code -ne '') {
      throw "远端备份失败（$code）"
    }
    throw "远端 SSH 执行失败（退出码 $($result.ExitCode)，请检查 SSH 别名、密钥与主机指纹配置）"
  }
  return [string]$result.StdOut
}

function Invoke-VaultScpDownload {
  param([string]$SshHost, [string]$RemoteRelativePath, [string]$LocalPath)
  if ($RemoteRelativePath -notmatch '\Alanlan-v1/backups/restaurant-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{16}/restaurant\.sqlite\z') {
    throw '远端备份路径无效'
  }
  $scpExe = Get-VaultScpExePath
  $argumentList = Get-VaultScpArguments -SshHost $SshHost -RemoteRelativePath $RemoteRelativePath -LocalPath $LocalPath
  $result = Invoke-VaultProcess -FilePath $scpExe -ArgumentList $argumentList -TimeoutMilliseconds 300000 -TimeoutMessage '下载备份超时'
  if ($result.ExitCode -ne 0) {
    throw "下载备份失败（scp 退出码 $($result.ExitCode)，请检查目录权限、磁盘空间与 SSH 配置）"
  }
  if (-not (Test-Path -LiteralPath $LocalPath -PathType Leaf)) {
    throw '下载备份失败（未生成本地文件）'
  }
}

function Test-VaultPythonCandidate {
  param([string]$Exe)
  try {
    $result = Invoke-VaultProcess -FilePath $Exe -ArgumentList @('-I', '-c', 'import sqlite3,sys;sys.exit(0 if sys.version_info[0]==3 else 1)') -TimeoutMilliseconds 8000 -TimeoutMessage 'Python 检测超时'
    return ($result.ExitCode -eq 0)
  } catch {
    return $false
  }
}

function Get-VaultPythonExe {
  if (-not [string]::IsNullOrEmpty($script:VaultPythonExe)) {
    return $script:VaultPythonExe
  }
  $candidates = @()
  foreach ($name in @('python.exe', 'python3.exe')) {
    $commands = @(Get-Command $name -CommandType Application -ErrorAction SilentlyContinue)
    foreach ($command in $commands) {
      $candidates += [string]$command.Source
    }
  }
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if (Test-VaultPythonCandidate -Exe $candidate) {
      $script:VaultPythonExe = $candidate
      return $candidate
    }
  }
  throw '未找到可用的 Python 3（需内置 sqlite3 模块）'
}

function Invoke-VaultPython {
  param([string]$Script, [string[]]$Arguments, [int]$TimeoutMilliseconds = 120000)
  $pythonExe = Get-VaultPythonExe
  $argumentList = @('-I', '-')
  if ($null -ne $Arguments) {
    $argumentList += $Arguments
  }
  return Invoke-VaultProcess -FilePath $pythonExe -ArgumentList $argumentList -InputText $Script -TimeoutMilliseconds $TimeoutMilliseconds -TimeoutMessage '本地数据库处理超时'
}

function Get-VaultDatabaseError {
  param([string]$Code)
  switch ($Code) {
    'OPEN' { return '无法打开数据库文件' }
    'INTEGRITY' { return '数据库完整性校验失败' }
    'FOREIGN_KEY' { return '数据库外键校验失败' }
    'TABLES' { return '数据库缺少必要表或字段' }
    'RESTORE' { return '恢复副本清理会话或邀请码失败' }
    'VACUUM' { return '恢复副本整理失败' }
    'SESSIONS' { return '恢复副本仍包含会话' }
    'INVITES' { return '恢复副本仍包含有效邀请码' }
    'PRESERVE' { return '恢复副本账号/菜/照片数量发生变化' }
    'FINAL_CHECK' { return '恢复副本最终校验失败' }
    default { return '数据库处理失败' }
  }
}

function Get-VaultVerifyPython {
  return @'
import sqlite3, sys
from pathlib import Path

def fail(code):
    print(code)
    raise SystemExit(1)

required = {
    'restaurants': ('id', 'revision', 'doc', 'invite_code', 'invite_expires_at', 'created_at', 'updated_at'),
    'users': ('id', 'restaurant_id', 'username', 'password_hash', 'created_at'),
    'sessions': ('token_hash', 'user_id', 'expires_at', 'created_at'),
    'idempotency': ('restaurant_id', 'request_id', 'actor_id', 'request_hash', 'created_revision', 'created_at'),
    'photos': ('id', 'restaurant_id', 'mime', 'width', 'height', 'bytes', 'thumb', 'created_at'),
}
try:
    uri = Path(sys.argv[1]).resolve().as_uri() + '?mode=ro'
    db = sqlite3.connect(uri, uri=True)
except Exception:
    fail('OPEN')
try:
    rows = db.execute('PRAGMA integrity_check').fetchall()
except Exception:
    fail('INTEGRITY')
if len(rows) == 0 or any(len(row) != 1 or row[0] != 'ok' for row in rows):
    fail('INTEGRITY')
try:
    if db.execute('PRAGMA foreign_key_check').fetchall():
        fail('FOREIGN_KEY')
except SystemExit:
    raise
except Exception:
    fail('FOREIGN_KEY')
try:
    names = {row[0] for row in db.execute('SELECT name FROM sqlite_master WHERE type = ?', ('table',))}
    columns = {}
    for name in required:
        columns[name] = {row[1] for row in db.execute('PRAGMA table_info(' + name + ')')}
except Exception:
    fail('TABLES')
for name, cols in required.items():
    if name not in names or not set(cols) <= columns[name]:
        fail('TABLES')
db.close()
print('OK')
'@
}

function Get-VaultRestorePython {
  return @'
import sqlite3, sys

def fail(code):
    print(code)
    raise SystemExit(1)

try:
    db = sqlite3.connect(sys.argv[1], isolation_level=None)
    db.execute('PRAGMA foreign_keys = ON')
    db.execute('PRAGMA secure_delete = ON')
    db.execute('PRAGMA journal_mode = DELETE')
    db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
except Exception:
    fail('OPEN')
try:
    before = {}
    for table in ('restaurants', 'users', 'photos', 'idempotency'):
        before[table] = db.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0]
    db.execute('BEGIN IMMEDIATE')
    db.execute('DELETE FROM sessions')
    db.execute('UPDATE restaurants SET invite_code = NULL, invite_expires_at = NULL WHERE invite_code IS NOT NULL OR invite_expires_at IS NOT NULL')
    db.execute('COMMIT')
except Exception:
    try:
        db.execute('ROLLBACK')
    except Exception:
        pass
    fail('RESTORE')
try:
    db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    db.execute('VACUUM')
except Exception:
    fail('VACUUM')
try:
    rows = db.execute('PRAGMA integrity_check').fetchall()
    if len(rows) == 0 or any(len(row) != 1 or row[0] != 'ok' for row in rows):
        fail('INTEGRITY')
    if db.execute('PRAGMA foreign_key_check').fetchall():
        fail('FOREIGN_KEY')
    if db.execute('SELECT COUNT(*) FROM sessions').fetchone()[0] != 0:
        fail('SESSIONS')
    if db.execute('SELECT COUNT(*) FROM restaurants WHERE invite_code IS NOT NULL OR invite_expires_at IS NOT NULL').fetchone()[0] != 0:
        fail('INVITES')
    for table, count in before.items():
        if db.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] != count:
            fail('PRESERVE')
except SystemExit:
    raise
except Exception:
    fail('FINAL_CHECK')
db.close()
print('OK')
'@
}

function Test-VaultSqliteDatabase {
  param([string]$Path)
  $result = Invoke-VaultPython -Script (Get-VaultVerifyPython) -Arguments @($Path) -TimeoutMilliseconds 120000
  $output = ([string]$result.StdOut).Trim()
  if ($result.ExitCode -ne 0 -or $output -ne 'OK') {
    if ($output -match '\A[A-Z_]+\z') {
      throw (Get-VaultDatabaseError -Code $output)
    }
    throw '数据库校验失败'
  }
}

function Get-VaultFileSha256 {
  param([string]$Path)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    try {
      $hashBytes = $sha.ComputeHash($stream)
    } finally {
      $stream.Dispose()
    }
  } catch {
    throw '无法读取备份文件计算 SHA-256（文件不存在、权限不足或被占用）'
  } finally {
    $sha.Dispose()
  }
  return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
}

function Get-VaultExpectedSha256 {
  param([string]$SourcePath)
  $sidecarPath = $SourcePath + '.sha256'
  if (-not (Test-Path -LiteralPath $sidecarPath -PathType Leaf)) {
    throw '缺少配套校验和文件（.sha256）'
  }
  try {
    $raw = [System.IO.File]::ReadAllText($sidecarPath)
  } catch {
    throw '无法读取配套校验和文件'
  }
  if ($null -eq $raw) {
    throw '校验和文件格式无效'
  }
  $text = $raw.TrimEnd([char[]]"`r`n")
  if ($text.Length -eq 0 -or $text -match "[`r`n]") {
    throw '校验和文件格式无效'
  }
  $match = [regex]::Match($text, '\A([0-9a-fA-F]{64})[ \t]+\*?([^\r\n]+)\z')
  if (-not $match.Success) {
    throw '校验和文件格式无效'
  }
  if ($match.Groups[2].Value -cne ([System.IO.Path]::GetFileName($SourcePath))) {
    throw '校验和文件与备份文件名不匹配'
  }
  return $match.Groups[1].Value.ToLowerInvariant()
}

function Assert-VaultBackup {
  param([string]$SourcePath)
  if ([string]::IsNullOrWhiteSpace($SourcePath)) {
    throw '缺少 -Source 参数'
  }
  $fullPath = $null
  try {
    $fullPath = [System.IO.Path]::GetFullPath($SourcePath)
  } catch {
    throw 'Source 路径无效'
  }
  if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
    throw '未找到备份文件'
  }
  $expected = Get-VaultExpectedSha256 -SourcePath $fullPath
  $actual = Get-VaultFileSha256 -Path $fullPath
  if (-not [string]::Equals($expected, $actual, [System.StringComparison]::Ordinal)) {
    throw '备份文件 SHA-256 校验和不匹配'
  }
  Test-VaultSqliteDatabase -Path $fullPath
  return [pscustomobject]@{ Path = $fullPath; Sha256 = $actual }
}

function Resolve-VaultDirectory {
  param([string]$Path, [string]$Label = 'Directory')
  if ([string]::IsNullOrWhiteSpace($Path)) {
    throw "缺少 -$Label 参数"
  }
  $fullPath = $null
  try {
    $fullPath = [System.IO.Path]::GetFullPath($Path)
  } catch {
    throw "$Label 路径无效"
  }
  $root = [System.IO.Path]::GetPathRoot($fullPath)
  if ([string]::IsNullOrEmpty($root)) {
    throw "$Label 必须是绝对路径"
  }
  if ($fullPath.TrimEnd([char[]]"\/") -eq $root.TrimEnd([char[]]"\/")) {
    throw "$Label 不能是磁盘或共享根目录"
  }
  if ([System.IO.File]::Exists($fullPath)) {
    throw "$Label 路径不是目录"
  }
  $createdByUs = $false
  if (-not [System.IO.Directory]::Exists($fullPath)) {
    try {
      [void][System.IO.Directory]::CreateDirectory($fullPath)
      $createdByUs = $true
    } catch {
      throw "无法创建 $Label 目录（权限不足或路径不可用）"
    }
  }
  return [pscustomobject]@{ Path = $fullPath; CreatedByUs = $createdByUs }
}

function Get-VaultProtectedDatabasePaths {
  $paths = @()
  try {
    $paths += [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($PSScriptRoot, '..', '..', 'apps', 'lanlan', '.data', 'lanlan.sqlite'))
    $paths += [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($PSScriptRoot, '..', '..', 'apps', 'lanlan', '.data', 'restaurant.sqlite'))
  } catch {}
  try {
    if (-not [string]::IsNullOrWhiteSpace($HOME)) {
      $paths += [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($HOME, 'lanlan-v1', 'data', 'restaurant.sqlite'))
    }
  } catch {}
  try {
    $envDb = [Environment]::GetEnvironmentVariable('LANLAN_DB')
    if (-not [string]::IsNullOrWhiteSpace($envDb) -and $envDb.Trim() -ne ':memory:') {
      $paths += [System.IO.Path]::GetFullPath($envDb)
    }
  } catch {}
  return $paths
}

function Remove-VaultOwnedFile {
  param([string]$Path)
  if ([System.IO.File]::Exists($Path)) {
    try { [System.IO.File]::Delete($Path) } catch {}
  }
}

function Remove-VaultOwnedEmptyDirectory {
  param($DirectoryInfo)
  if ($null -eq $DirectoryInfo -or -not $DirectoryInfo.CreatedByUs) { return }
  if (-not [System.IO.Directory]::Exists($DirectoryInfo.Path)) { return }
  try {
    if (@([System.IO.Directory]::GetFileSystemEntries($DirectoryInfo.Path)).Count -eq 0) {
      [System.IO.Directory]::Delete($DirectoryInfo.Path, $false)
    }
  } catch {}
}

function Copy-VaultFileExclusive {
  param([string]$SourcePath, [string]$TargetPath)
  $sourceStream = $null
  $targetStream = $null
  $targetCreated = $false
  try {
    $sourceStream = [System.IO.File]::Open($SourcePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    $targetStream = [System.IO.File]::Open($TargetPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $targetCreated = $true
    $sourceStream.CopyTo($targetStream, 81920)
    $targetStream.Flush()
  } catch {
    if ($targetCreated) {
      try { [System.IO.File]::Delete($TargetPath) } catch {}
    }
    throw
  } finally {
    if ($null -ne $targetStream) { $targetStream.Dispose() }
    if ($null -ne $sourceStream) { $sourceStream.Dispose() }
  }
}

function New-VaultBackupName {
  $stamp = [DateTime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
  $random = [Guid]::NewGuid().ToString('N').Substring(0, 16).ToLowerInvariant()
  return ('restaurant-' + $stamp + '-' + $random)
}

function New-VaultRestoreName {
  $stamp = [DateTime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
  $random = [Guid]::NewGuid().ToString('N').Substring(0, 16).ToLowerInvariant()
  return ('lanlan-restore-' + $stamp + '-' + $random + '.sqlite')
}

function Invoke-VaultBackup {
  param([string]$SshHost, [string]$Directory)
  Assert-VaultSshHost -Value $SshHost
  $directoryInfo = Resolve-VaultDirectory -Path $Directory -Label 'Directory'
  $directoryPath = $directoryInfo.Path
  $name = New-VaultBackupName
  Assert-VaultBackupName -Name $name
  $finalName = $name + '.sqlite'
  $finalSqlite = Join-Path $directoryPath $finalName
  $finalSidecar = Join-Path $directoryPath ($finalName + '.sha256')
  if ([System.IO.File]::Exists($finalSqlite) -or [System.IO.File]::Exists($finalSidecar)) {
    Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
    throw '目标备份文件已存在，拒绝覆盖'
  }
  $tempPath = Join-Path $directoryPath ('.vault-' + [Guid]::NewGuid().ToString('N') + '.part')
  $tempCreated = $false
  $finalSqliteCreated = $false
  $sidecarCreated = $false
  try {
    try {
      $tempStream = [System.IO.File]::Open($tempPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
      $tempCreated = $true
      $tempStream.Dispose()
    } catch {
      throw '备份目录不可写或权限不足'
    }
    $remoteScript = Get-VaultRemoteBackupScript -Name $name
    $remoteHashText = [string](Invoke-VaultSshCapture -SshHost $SshHost -RemoteCommand $remoteScript)
    $remoteHashText = $remoteHashText.TrimEnd([char[]]"`r`n")
    if ($remoteHashText -notmatch '\A[0-9a-fA-F]{64}\z') {
      throw '远端返回的 SHA-256 无效'
    }
    $remoteHash = $remoteHashText.ToLowerInvariant()
    $remoteRelativePath = Get-VaultRemoteRelativePath -Name $name
    Invoke-VaultScpDownload -SshHost $SshHost -RemoteRelativePath $remoteRelativePath -LocalPath $tempPath
    $downloadedHash = Get-VaultFileSha256 -Path $tempPath
    if (-not [string]::Equals($downloadedHash, $remoteHash, [System.StringComparison]::Ordinal)) {
      throw '下载后的备份 SHA-256 与远端不一致'
    }
    Test-VaultSqliteDatabase -Path $tempPath
    try {
      Copy-VaultFileExclusive -SourcePath $tempPath -TargetPath $finalSqlite
      $finalSqliteCreated = $true
    } catch {
      throw '生成备份文件失败（目标已存在或权限不足）'
    }
    $finalHash = Get-VaultFileSha256 -Path $finalSqlite
    if (-not [string]::Equals($finalHash, $remoteHash, [System.StringComparison]::Ordinal)) {
      throw '落盘备份 SHA-256 校验失败'
    }
    try {
      $sidecarText = $remoteHash + '  ' + $finalName + "`n"
      $sidecarBytes = [System.Text.Encoding]::ASCII.GetBytes($sidecarText)
      $sidecarStream = [System.IO.File]::Open($finalSidecar, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
      $sidecarCreated = $true
      try {
        $sidecarStream.Write($sidecarBytes, 0, $sidecarBytes.Length)
        $sidecarStream.Flush()
      } finally {
        $sidecarStream.Dispose()
      }
    } catch {
      throw '写入校验和文件失败（目标已存在或权限不足）'
    }
    Remove-VaultOwnedFile -Path $tempPath
    $tempCreated = $false
    Write-Output '离机备份完成并通过本地校验'
    Write-Output ('  本地备份: ' + $finalSqlite)
    Write-Output ('  校验文件: ' + $finalSidecar)
    Write-Output ('  SHA-256: ' + $remoteHash)
    Write-Output ('  远端保留: ' + $remoteRelativePath)
  } catch {
    if ($sidecarCreated) { Remove-VaultOwnedFile -Path $finalSidecar }
    if ($finalSqliteCreated) { Remove-VaultOwnedFile -Path $finalSqlite }
    if ($tempCreated) { Remove-VaultOwnedFile -Path $tempPath }
    Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
    throw
  }
}

function Invoke-VaultVerify {
  param([string]$Source)
  $info = Assert-VaultBackup -SourcePath $Source
  Write-Output '备份校验通过'
  Write-Output ('  备份文件: ' + $info.Path)
  Write-Output ('  SHA-256: ' + $info.Sha256)
}

function Invoke-VaultRestoreCopy {
  param([string]$Source, [string]$Directory)
  $sourceInfo = Assert-VaultBackup -SourcePath $Source
  $directoryInfo = Resolve-VaultDirectory -Path $Directory -Label 'Directory'
  $directoryPath = $directoryInfo.Path
  $protectedDirectories = @()
  foreach ($protectedPath in (Get-VaultProtectedDatabasePaths)) {
    try {
      $parent = [System.IO.Path]::GetDirectoryName($protectedPath)
      if (-not [string]::IsNullOrEmpty($parent)) { $protectedDirectories += $parent }
    } catch {}
  }
  foreach ($protectedDir in $protectedDirectories) {
    if ([string]::Equals($protectedDir, $directoryPath, [System.StringComparison]::OrdinalIgnoreCase)) {
      Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
      throw '拒绝在真实服务数据库目录中生成恢复副本'
    }
  }
  $name = New-VaultRestoreName
  Assert-VaultRestoreName -Name $name
  $target = Join-Path $directoryPath $name
  $fullTarget = [System.IO.Path]::GetFullPath($target)
  if ([string]::Equals($fullTarget, $sourceInfo.Path, [System.StringComparison]::OrdinalIgnoreCase)) {
    Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
    throw '恢复目标不能与源备份相同'
  }
  foreach ($protectedPath in (Get-VaultProtectedDatabasePaths)) {
    if ([string]::Equals($fullTarget, $protectedPath, [System.StringComparison]::OrdinalIgnoreCase)) {
      Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
      throw '恢复目标不能是真实服务数据库'
    }
  }
  if ([System.IO.File]::Exists($fullTarget)) {
    Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
    throw '恢复目标已存在，拒绝覆盖'
  }
  $targetCreated = $false
  try {
    try {
      Copy-VaultFileExclusive -SourcePath $sourceInfo.Path -TargetPath $fullTarget
      $targetCreated = $true
    } catch {
      throw '无法生成恢复副本（目标已存在或权限不足）'
    }
    $copyHash = Get-VaultFileSha256 -Path $fullTarget
    if (-not [string]::Equals($copyHash, $sourceInfo.Sha256, [System.StringComparison]::Ordinal)) {
      throw '恢复副本复制校验失败'
    }
    $result = Invoke-VaultPython -Script (Get-VaultRestorePython) -Arguments @($fullTarget) -TimeoutMilliseconds 180000
    $output = ([string]$result.StdOut).Trim()
    if ($result.ExitCode -ne 0 -or $output -ne 'OK') {
      if ($output -match '\A[A-Z_]+\z') {
        throw (Get-VaultDatabaseError -Code $output)
      }
      throw '恢复副本处理失败'
    }
    $hash = Get-VaultFileSha256 -Path $fullTarget
    Write-Output '恢复演练副本已生成（仅本地离线，不替换服务数据库）'
    Write-Output ('  副本文件: ' + $fullTarget)
    Write-Output ('  SHA-256: ' + $hash)
    Write-Output '  已删除全部会话并失效全部邀请码；账号、餐厅数据与照片保留'
  } catch {
    if ($targetCreated) { Remove-VaultOwnedFile -Path $fullTarget }
    Remove-VaultOwnedEmptyDirectory -DirectoryInfo $directoryInfo
    throw
  }
}

function Invoke-VaultMain {
  try {
    switch ($Action) {
      'Backup' { Invoke-VaultBackup -SshHost $SshHost -Directory $Directory }
      'Verify' { Invoke-VaultVerify -Source $Source }
      'RestoreCopy' { Invoke-VaultRestoreCopy -Source $Source -Directory $Directory }
      default {
        if ([string]::IsNullOrWhiteSpace($Action)) {
          throw '缺少 -Action 参数（可用: Backup|Verify|RestoreCopy）'
        }
        throw '不支持的 -Action 参数（可用: Backup|Verify|RestoreCopy）'
      }
    }
  } catch {
    [Console]::Error.WriteLine('错误: ' + $_.Exception.Message)
    exit 1
  }
}

if ($MyInvocation.InvocationName -ne '.') {
  Invoke-VaultMain
}
