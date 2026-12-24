param(
  [string]$Action,
  [string]$SshHost
)

$script:KitchenBridgePort = 44319
$script:KitchenLoopback = '127.0.0.1'

function Assert-KitchenSshHost {
  param([string]$Value)
  if ([string]::IsNullOrWhiteSpace($Value)) {
    throw '缺少 -SshHost 参数'
  }
  if ($Value -notmatch '\A[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}\z') {
    throw 'SshHost 参数格式无效'
  }
}

function Get-KitchenLocalSettingsPath {
  return (Join-Path $HOME '.claude\settings.json')
}

function Get-KitchenLocalKey {
  $settingsPath = Get-KitchenLocalSettingsPath
  if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) {
    throw '未找到本机 Claude 配置 ~/.claude/settings.json'
  }
  try {
    $raw = [System.IO.File]::ReadAllText($settingsPath)
  } catch {
    throw '无法读取本机 Claude 配置'
  }
  $config = $null
  try {
    $config = $raw | ConvertFrom-Json
  } catch {
    throw '本机 Claude 配置不是合法 JSON'
  }
  if ($null -eq $config -or $null -eq $config.env) {
    throw '本机 Claude 配置缺少 env 字段'
  }
  $baseUrl = [string]$config.env.ANTHROPIC_BASE_URL
  if ([string]::IsNullOrWhiteSpace($baseUrl)) {
    throw '本机 Claude 配置缺少 ANTHROPIC_BASE_URL'
  }
  $uri = $null
  try {
    $uri = New-Object System.Uri($baseUrl)
  } catch {
    throw '本机 Claude 配置的 ANTHROPIC_BASE_URL 无效'
  }
  if (-not $uri.IsAbsoluteUri -or
      -not ($uri.Scheme -eq 'http' -or $uri.Scheme -eq 'https') -or
      -not $uri.IsLoopback -or
      $uri.Port -ne 3425 -or
      $uri.UserInfo -ne '') {
    throw '本机 Claude 配置的 ANTHROPIC_BASE_URL 不是回环 3425 地址，已拒绝连接'
  }
  $token = [string]$config.env.ANTHROPIC_AUTH_TOKEN
  if ([string]::IsNullOrWhiteSpace($token) -or $token -match "[`r`n`t`0]") {
    throw '本机 Claude 配置缺少有效的 ANTHROPIC_AUTH_TOKEN'
  }
  return $token
}

function Get-KitchenSshExePath {
  $command = Get-Command ssh.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $command) {
    throw '未找到本机 ssh.exe'
  }
  return [string]$command.Source
}

function Get-KitchenNodeExePath {
  $command = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $command) {
    throw '未找到本机 node.exe'
  }
  return [string]$command.Source
}

function Format-KitchenArgumentList {
  param([string[]]$ArgumentList)
  $parts = @()
  foreach ($arg in $ArgumentList) {
    if ($arg -eq '') {
      $parts += '""'
    } elseif ($arg -match '[\s"]') {
      if ($arg.Contains('"')) {
        throw '参数包含不支持的引号字符'
      }
      $parts += ('"' + $arg + '"')
    } else {
      $parts += $arg
    }
  }
  return ($parts -join ' ')
}

function New-KitchenHiddenStartInfo {
  param([string]$FilePath, [string]$Arguments)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $FilePath
  $psi.Arguments = $Arguments
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  return $psi
}

function New-KitchenNodeStartInfo {
  param([string]$NodeExe, [string]$ScriptPath, [string]$LocalKey, [string]$LinkKey)
  $psi = New-KitchenHiddenStartInfo -FilePath $NodeExe -Arguments ('"' + $ScriptPath + '"')
  $psi.EnvironmentVariables.Clear()
  if (-not [string]::IsNullOrEmpty($env:SystemRoot)) {
    $psi.EnvironmentVariables['SystemRoot'] = $env:SystemRoot
  }
  $psi.EnvironmentVariables['LANLAN_LOCAL_KEY'] = $LocalKey
  $psi.EnvironmentVariables['LANLAN_LINK_KEY'] = $LinkKey
  return $psi
}

function Get-KitchenSshBaseArguments {
  return @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlgorithms=ssh-ed25519')
}

function Get-KitchenSshForwardArguments {
  param([string]$SshHost)
  Assert-KitchenSshHost -Value $SshHost
  $list = @()
  $list += Get-KitchenSshBaseArguments
  $list += @(
    '-NT',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-R', '127.0.0.1:44319:127.0.0.1:44319',
    $SshHost
  )
  return $list
}

function Get-KitchenSetupCodeCommand {
  return 'grep -m1 ''^LANLAN_SETUP_CODE='' $HOME/lanlan-v1/runtime.env | cut -d= -f2-'
}

function Get-KitchenLinkKeyCommand {
  return 'grep -m1 ''^LANLAN_AI_KEY='' $HOME/lanlan-v1/runtime.env | cut -d= -f2-'
}

function Get-KitchenSshCaptureArguments {
  param([string]$SshHost, [string]$RemoteCommand)
  Assert-KitchenSshHost -Value $SshHost
  $list = @()
  $list += Get-KitchenSshBaseArguments
  $list += @($SshHost, $RemoteCommand)
  return $list
}

function Invoke-KitchenSshCapture {
  param([string]$SshHost, [string]$RemoteCommand)
  $sshExe = Get-KitchenSshExePath
  $argumentList = Get-KitchenSshCaptureArguments -SshHost $SshHost -RemoteCommand $RemoteCommand
  $psi = New-KitchenHiddenStartInfo -FilePath $sshExe -Arguments (Format-KitchenArgumentList -ArgumentList $argumentList)
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $process = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $process) {
    throw '无法启动 ssh.exe'
  }
  $outTask = $process.StandardOutput.ReadToEndAsync()
  $errTask = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit(20000)) {
    try { $process.Kill() } catch {}
    throw '读取远端配置超时'
  }
  $process.WaitForExit()
  $stdout = $outTask.Result
  [void]$errTask.Result
  $exitCode = $process.ExitCode
  if ($exitCode -ne 0) {
    throw "读取远端配置失败（ssh 退出码 $exitCode）"
  }
  return [string]$stdout
}

function Read-KitchenSingleRemoteValue {
  param([string]$Raw, [string]$Pattern, [string]$ErrorMessage)
  if ($null -eq $Raw) {
    $Raw = ''
  }
  $value = $Raw.TrimEnd([char[]]"`r`n")
  if ($value.Length -eq 0 -or $value -cnotmatch $Pattern) {
    throw $ErrorMessage
  }
  return $value
}

function Get-KitchenRemoteSetupCode {
  param([string]$SshHost)
  Assert-KitchenSshHost -Value $SshHost
  $raw = Invoke-KitchenSshCapture -SshHost $SshHost -RemoteCommand (Get-KitchenSetupCodeCommand)
  return (Read-KitchenSingleRemoteValue -Raw $raw -Pattern '\A[0-9a-f]{16}\z' -ErrorMessage '未读取到有效的开店码（远端 LANLAN_SETUP_CODE 缺失或格式不符）')
}

function Get-KitchenRemoteLinkKey {
  param([string]$SshHost)
  Assert-KitchenSshHost -Value $SshHost
  $raw = Invoke-KitchenSshCapture -SshHost $SshHost -RemoteCommand (Get-KitchenLinkKeyCommand)
  return (Read-KitchenSingleRemoteValue -Raw $raw -Pattern '\A[0-9A-Fa-f]{64}\z' -ErrorMessage '未读取到有效的远端 LANLAN_AI_KEY（缺失或格式不符）')
}

function Set-KitchenClipboardText {
  param([string]$Value)
  try {
    Set-Clipboard -Value $Value
  } catch {
    throw '写入剪贴板失败'
  }
}

function Get-KitchenStateDirectory {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw '环境变量 LOCALAPPDATA 未设置'
  }
  return (Join-Path $env:LOCALAPPDATA 'CookingAtlas\Lanlan')
}

function Get-KitchenStatePath {
  return (Join-Path (Get-KitchenStateDirectory) 'state.json')
}

function New-KitchenEmptyState {
  return [pscustomobject]@{ host = $null; node = $null; ssh = $null }
}

function ConvertTo-KitchenStateEntry {
  param($Raw)
  if ($null -eq $Raw) {
    return $null
  }
  $pidValue = 0
  if (-not [int]::TryParse([string]$Raw.pid, [ref]$pidValue) -or $pidValue -le 0) {
    throw '本机状态文件损坏'
  }
  $ticks = [string]$Raw.startTicks
  if ($ticks -notmatch '\A[0-9]{1,20}\z') {
    throw '本机状态文件损坏'
  }
  return [pscustomobject]@{ pid = $pidValue; startTicks = $ticks }
}

function Read-KitchenState {
  $path = Get-KitchenStatePath
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    return (New-KitchenEmptyState)
  }
  try {
    $raw = [System.IO.File]::ReadAllText($path)
    $obj = $raw | ConvertFrom-Json
  } catch {
    throw '本机状态文件损坏，无法读取'
  }
  if ($null -eq $obj) {
    throw '本机状态文件损坏，无法读取'
  }
  $hostValue = [string]$obj.host
  if ([string]::IsNullOrWhiteSpace($hostValue) -or $hostValue -notmatch '\A[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}\z') {
    throw '本机状态文件损坏，无法读取'
  }
  $state = New-KitchenEmptyState
  $state.host = $hostValue
  $state.node = ConvertTo-KitchenStateEntry -Raw $obj.node
  $state.ssh = ConvertTo-KitchenStateEntry -Raw $obj.ssh
  return $state
}

function Write-KitchenState {
  param($State)
  $directory = Get-KitchenStateDirectory
  if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $directory -Force
  }
  $hostJson = $null
  if ($null -ne $State.host) {
    $hostJson = [string]$State.host
  }
  $nodeJson = $null
  if ($null -ne $State.node) {
    $nodeJson = [ordered]@{ pid = [int]$State.node.pid; startTicks = [string]$State.node.startTicks }
  }
  $sshJson = $null
  if ($null -ne $State.ssh) {
    $sshJson = [ordered]@{ pid = [int]$State.ssh.pid; startTicks = [string]$State.ssh.startTicks }
  }
  $payload = [ordered]@{ host = $hostJson; node = $nodeJson; ssh = $sshJson }
  $json = $payload | ConvertTo-Json -Depth 4
  [System.IO.File]::WriteAllText((Get-KitchenStatePath), $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Remove-KitchenStateFile {
  $path = Get-KitchenStatePath
  if (Test-Path -LiteralPath $path -PathType Leaf) {
    Remove-Item -LiteralPath $path -Force -ErrorAction Stop
  }
}

function Get-KitchenProcessSnapshot {
  param([int]$ProcessId)
  if ($ProcessId -le 0) {
    return $null
  }
  try {
    $process = Get-Process -Id $ProcessId -ErrorAction Stop
    $wmi = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = " + $ProcessId) -ErrorAction Stop
    if ($null -eq $wmi) {
      return $null
    }
    return [pscustomobject]@{
      pid = [int]$process.Id
      name = [string]$process.ProcessName
      startTicks = [string]$process.StartTime.ToUniversalTime().Ticks
      commandLine = [string]$wmi.CommandLine
    }
  } catch {
    return $null
  }
}

function Test-KitchenNodeIdentity {
  param($Entry)
  if ($null -eq $Entry) {
    return $false
  }
  $snapshot = Get-KitchenProcessSnapshot -ProcessId ([int]$Entry.pid)
  if ($null -eq $snapshot) {
    return $false
  }
  if ($snapshot.name -ne 'node') {
    return $false
  }
  if ([string]$snapshot.startTicks -ne [string]$Entry.startTicks) {
    return $false
  }
  $commandLine = (($snapshot.commandLine -replace '/', '\').ToLowerInvariant()).Trim()
  return ($commandLine -match '\\apps\\lanlan\\scripts\\kitchen-ai\.mjs"?$')
}

function Test-KitchenSshIdentity {
  param($Entry, [string]$SshHost)
  if ($null -eq $Entry) {
    return $false
  }
  try {
    Assert-KitchenSshHost -Value $SshHost
  } catch {
    return $false
  }
  $snapshot = Get-KitchenProcessSnapshot -ProcessId ([int]$Entry.pid)
  if ($null -eq $snapshot) {
    return $false
  }
  if ($snapshot.name -ne 'ssh') {
    return $false
  }
  if ([string]$snapshot.startTicks -ne [string]$Entry.startTicks) {
    return $false
  }
  $expected = Format-KitchenArgumentList -ArgumentList (Get-KitchenSshForwardArguments -SshHost $SshHost)
  $commandLine = (($snapshot.commandLine -replace '\s+', ' ').Trim())
  return $commandLine.EndsWith($expected, [System.StringComparison]::Ordinal)
}

function Get-KitchenPortListeners {
  param([int]$Port)
  $listeners = @()
  try {
    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
  } catch {
    $connections = @()
  }
  foreach ($connection in $connections) {
    $listeners += [pscustomobject]@{
      localAddress = [string]$connection.LocalAddress
      owningProcess = [int]$connection.OwningProcess
    }
  }
  return $listeners
}

function Test-KitchenPortOwnedByProcess {
  param([int]$Port, [int]$ProcessId)
  $listeners = @(Get-KitchenPortListeners -Port $Port)
  if ($listeners.Count -eq 0) {
    return $false
  }
  foreach ($listener in $listeners) {
    if ([int]$listener.owningProcess -ne $ProcessId) {
      return $false
    }
    if ([string]$listener.localAddress -ne '127.0.0.1') {
      return $false
    }
  }
  return $true
}

function Start-KitchenNodeProcess {
  param([string]$NodeExe, [string]$ScriptPath, [string]$LocalKey, [string]$LinkKey)
  $psi = New-KitchenNodeStartInfo -NodeExe $NodeExe -ScriptPath $ScriptPath -LocalKey $LocalKey -LinkKey $LinkKey
  $process = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $process) {
    throw '无法启动本机模型桥接进程'
  }
  return $process
}

function Start-KitchenSshProcess {
  param([string]$SshExe, [string]$SshHost)
  $argumentList = Get-KitchenSshForwardArguments -SshHost $SshHost
  $psi = New-KitchenHiddenStartInfo -FilePath $SshExe -Arguments (Format-KitchenArgumentList -ArgumentList $argumentList)
  $process = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $process) {
    throw '无法启动 SSH 隧道进程'
  }
  return $process
}

function Stop-KitchenProcessById {
  param([int]$ProcessId)
  try {
    $process = Get-Process -Id $ProcessId -ErrorAction Stop
    $process.Kill()
    if (-not $process.WaitForExit(5000)) {
      return $false
    }
    return $true
  } catch {
    if ($null -eq (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) {
      return $true
    }
    return $false
  }
}

function Invoke-KitchenCopySetup {
  param([string]$SshHost)
  Assert-KitchenSshHost -Value $SshHost
  $code = $null
  try {
    $code = Get-KitchenRemoteSetupCode -SshHost $SshHost
    Set-KitchenClipboardText -Value $code
    Write-Output '开店码已复制到剪贴板（16 位），请粘贴到餐厅设置页。'
  } finally {
    $code = $null
  }
}

function Invoke-KitchenConnect {
  param([string]$SshHost)
  Assert-KitchenSshHost -Value $SshHost
  $state = Read-KitchenState

  if ($null -ne $state.host -and $state.host -ne $SshHost) {
    if ($null -ne $state.ssh) {
      if (Test-KitchenSshIdentity -Entry $state.ssh -SshHost $state.host) {
        if (-not (Stop-KitchenProcessById -ProcessId ([int]$state.ssh.pid))) {
          throw '停止旧 SSH 隧道进程失败，请重试 Stop'
        }
      }
    }
    if ($null -ne $state.node) {
      if (Test-KitchenNodeIdentity -Entry $state.node) {
        if (-not (Stop-KitchenProcessById -ProcessId ([int]$state.node.pid))) {
          throw '停止旧本机桥接进程失败，请重试 Stop'
        }
      }
    }
    $state = [pscustomobject]@{ host = $SshHost; node = $null; ssh = $null }
    Write-KitchenState -State $state
  }

  $nodeReused = $false
  if ($null -ne $state.node) {
    $nodeAlive = Test-KitchenNodeIdentity -Entry $state.node
    $nodePortOk = $false
    if ($nodeAlive) {
      $nodePortOk = Test-KitchenPortOwnedByProcess -Port $script:KitchenBridgePort -ProcessId ([int]$state.node.pid)
    }
    if ($nodeAlive -and $nodePortOk) {
      $nodeReused = $true
    } else {
      if ($nodeAlive) {
        if (-not (Stop-KitchenProcessById -ProcessId ([int]$state.node.pid))) {
          throw '停止异常的本机桥接进程失败，请重试 Stop'
        }
      }
      $state.node = $null
      Write-KitchenState -State $state
    }
  }

  if (-not $nodeReused) {
    $listeners = @(Get-KitchenPortListeners -Port $script:KitchenBridgePort)
    if ($listeners.Count -gt 0) {
      $pids = @($listeners | ForEach-Object { [string]$_.owningProcess } | Sort-Object -Unique) -join ', '
      throw "本机端口 $($script:KitchenBridgePort) 已被其他进程占用（PID: $pids），未做改动"
    }

    $scriptPath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\apps\lanlan\scripts\kitchen-ai.mjs'))
    if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
      throw '未找到本机模型桥接脚本 apps/lanlan/scripts/kitchen-ai.mjs'
    }
    $nodeExe = Get-KitchenNodeExePath
    $localKey = $null
    $linkKey = $null
    $process = $null
    try {
      $localKey = Get-KitchenLocalKey
      $linkKey = Get-KitchenRemoteLinkKey -SshHost $SshHost
      $process = Start-KitchenNodeProcess -NodeExe $nodeExe -ScriptPath $scriptPath -LocalKey $localKey -LinkKey $linkKey
      $nodePid = [int]$process.Id
      $nodeTicks = [string]$process.StartTime.ToUniversalTime().Ticks
      $deadline = (Get-Date).AddSeconds(10)
      $ready = $false
      while (-not $ready) {
        if ($process.HasExited) {
          throw "本机模型桥接进程提前退出（退出码 $($process.ExitCode)）"
        }
        if (Test-KitchenPortOwnedByProcess -Port $script:KitchenBridgePort -ProcessId $nodePid) {
          $ready = $true
          break
        }
        if ((Get-Date) -ge $deadline) {
          throw "等待本机模型桥接监听 127.0.0.1:$($script:KitchenBridgePort) 超时"
        }
        Start-Sleep -Milliseconds 200
      }
      $state.host = $SshHost
      $state.node = [pscustomobject]@{ pid = $nodePid; startTicks = $nodeTicks }
      Write-KitchenState -State $state
    } catch {
      if ($null -ne $process) {
        try {
          if (-not $process.HasExited) {
            $process.Kill()
            [void]$process.WaitForExit(3000)
          }
        } catch {}
      }
      throw
    } finally {
      $localKey = $null
      $linkKey = $null
    }
  } else {
    $nodePid = [int]$state.node.pid
  }

  if ($null -ne $state.ssh) {
    if (Test-KitchenSshIdentity -Entry $state.ssh -SshHost $state.host) {
      if (-not (Stop-KitchenProcessById -ProcessId ([int]$state.ssh.pid))) {
        throw '停止旧 SSH 隧道进程失败，请重试 Stop'
      }
    }
    $state.ssh = $null
    Write-KitchenState -State $state
  }

  $sshExe = Get-KitchenSshExePath
  $sshProcess = $null
  try {
    $sshProcess = Start-KitchenSshProcess -SshExe $sshExe -SshHost $SshHost
    $sshPid = [int]$sshProcess.Id
    $sshTicks = [string]$sshProcess.StartTime.ToUniversalTime().Ticks
    Start-Sleep -Milliseconds 500
    if ($sshProcess.HasExited) {
      throw "SSH 隧道进程启动失败（退出码 $($sshProcess.ExitCode)）"
    }
    $state.host = $SshHost
    $state.ssh = [pscustomobject]@{ pid = $sshPid; startTicks = $sshTicks }
    Write-KitchenState -State $state
  } catch {
    if ($null -ne $sshProcess) {
      try {
        if (-not $sshProcess.HasExited) {
          $sshProcess.Kill()
          [void]$sshProcess.WaitForExit(3000)
        }
      } catch {}
    }
    throw
  }

  $nodeText = '已启动'
  if ($nodeReused) {
    $nodeText = '已复用'
  }
  Write-Output '兰兰本机模型连接已就绪'
  Write-Output "  本机模型桥接: PID $nodePid，监听 127.0.0.1:$($script:KitchenBridgePort)（$nodeText）"
  Write-Output "  SSH 反向隧道: PID $sshPid（已启动）"
}

function Invoke-KitchenStatus {
  $state = Read-KitchenState
  if ($null -eq $state.host) {
    Write-Output '兰兰本机模型连接状态：未运行'
    return
  }
  $lines = @()
  if ($null -eq $state.node) {
    $lines += '本机模型桥接: 未运行'
  } else {
    $pidValue = [int]$state.node.pid
    $snapshot = Get-KitchenProcessSnapshot -ProcessId $pidValue
    if ($null -eq $snapshot) {
      $lines += "本机模型桥接: 未运行（记录 PID $pidValue 已不存在）"
    } elseif (-not (Test-KitchenNodeIdentity -Entry $state.node)) {
      $lines += "本机模型桥接: 异常（PID $pidValue 与本脚本记录不匹配）"
    } elseif (Test-KitchenPortOwnedByProcess -Port $script:KitchenBridgePort -ProcessId $pidValue) {
      $lines += "本机模型桥接: 健康（PID $pidValue，监听 127.0.0.1:$($script:KitchenBridgePort)）"
    } else {
      $lines += "本机模型桥接: 异常（PID $pidValue 未监听 127.0.0.1:$($script:KitchenBridgePort)）"
    }
  }
  if ($null -eq $state.ssh) {
    $lines += 'SSH 反向隧道: 未运行'
  } else {
    $pidValue = [int]$state.ssh.pid
    $snapshot = Get-KitchenProcessSnapshot -ProcessId $pidValue
    if ($null -eq $snapshot) {
      $lines += "SSH 反向隧道: 未运行（记录 PID $pidValue 已不存在）"
    } elseif (-not (Test-KitchenSshIdentity -Entry $state.ssh -SshHost $state.host)) {
      $lines += "SSH 反向隧道: 异常（PID $pidValue 与本脚本记录不匹配）"
    } else {
      $lines += "SSH 反向隧道: 健康（PID $pidValue）"
    }
  }
  Write-Output '兰兰本机模型连接状态：'
  foreach ($line in $lines) {
    Write-Output ("  " + $line)
  }
}

function Invoke-KitchenStop {
  $state = Read-KitchenState
  if ($null -eq $state.host -and $null -eq $state.node -and $null -eq $state.ssh) {
    Write-Output '兰兰本机模型连接未运行，无需停止。'
    return
  }
  $stopped = @()
  $stale = @()
  $failed = $false

  if ($null -ne $state.ssh) {
    $entry = $state.ssh
    if (Test-KitchenSshIdentity -Entry $entry -SshHost $state.host) {
      if (Stop-KitchenProcessById -ProcessId ([int]$entry.pid)) {
        $stopped += "SSH 反向隧道 PID $($entry.pid)"
        $state.ssh = $null
      } else {
        Write-Output "停止 SSH 反向隧道进程失败（PID $($entry.pid)）"
        $failed = $true
      }
    } else {
      $stale += "SSH 反向隧道 PID $($entry.pid)"
      $state.ssh = $null
    }
  }

  if ($null -ne $state.node) {
    $entry = $state.node
    if (Test-KitchenNodeIdentity -Entry $entry) {
      if (Stop-KitchenProcessById -ProcessId ([int]$entry.pid)) {
        $stopped += "本机模型桥接 PID $($entry.pid)"
        $state.node = $null
      } else {
        Write-Output "停止本机模型桥接进程失败（PID $($entry.pid)）"
        $failed = $true
      }
    } else {
      $stale += "本机模型桥接 PID $($entry.pid)"
      $state.node = $null
    }
  }

  if ($null -eq $state.node -and $null -eq $state.ssh) {
    Remove-KitchenStateFile
  } else {
    Write-KitchenState -State $state
  }

  if ($stopped.Count -gt 0) {
    Write-Output ("已停止: " + ($stopped -join '，'))
  }
  foreach ($item in $stale) {
    Write-Output ("记录已失效，未结束不匹配的进程: " + $item)
  }
  if ($stopped.Count -eq 0 -and $stale.Count -eq 0 -and -not $failed) {
    Write-Output '没有需要停止的受管进程。'
  }
  if ($failed) {
    throw '部分受管进程停止失败，状态文件已保留以便重试'
  }
}

function Invoke-KitchenMain {
  try {
    switch ($Action) {
      'Connect' { Invoke-KitchenConnect -SshHost $SshHost }
      'Status' { Invoke-KitchenStatus }
      'Stop' { Invoke-KitchenStop }
      'CopySetup' { Invoke-KitchenCopySetup -SshHost $SshHost }
      default {
        if ([string]::IsNullOrWhiteSpace($Action)) {
          throw '缺少 -Action 参数（可用: Connect|Status|Stop|CopySetup）'
        }
        throw '不支持的 -Action 参数（可用: Connect|Status|Stop|CopySetup）'
      }
    }
  } catch {
    [Console]::Error.WriteLine('错误: ' + $_.Exception.Message)
    exit 1
  }
}

if ($MyInvocation.InvocationName -ne '.') {
  Invoke-KitchenMain
}
