$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'kitchen.ps1')

$script:FakeLocalToken = 'fake-local-token-offline-only'
$script:FakeLinkKey = ('a' * 64)
$script:FakeSetupCode = '0123456789abcdef'
$script:TestRoot = Join-Path $env:TEMP ('lanlan-kitchen-selftest-' + [guid]::NewGuid().ToString('N'))
$script:OriginalLocalAppData = $env:LOCALAPPDATA
$script:OriginalParentMarker = $env:LANLAN_KITCHEN_SELFTEST_PARENT_ONLY

New-Item -ItemType Directory -Path $script:TestRoot -Force | Out-Null
$script:FakeLocalAppData = Join-Path $script:TestRoot 'localappdata'
New-Item -ItemType Directory -Path $script:FakeLocalAppData -Force | Out-Null
$env:LOCALAPPDATA = $script:FakeLocalAppData
$script:FakeSettingsPath = Join-Path $script:TestRoot 'home\.claude\settings.json'
$script:FakeNodeExe = Join-Path $script:TestRoot 'fake-node.exe'
$script:FakeSshExe = Join-Path $script:TestRoot 'fake-ssh.exe'
Set-Content -LiteralPath $script:FakeNodeExe -Encoding ASCII -Value ''
Set-Content -LiteralPath $script:FakeSshExe -Encoding ASCII -Value ''

$script:FakeListeners = @()
$script:FakeSnapshots = @{}
$script:FakeClipboard = $null
$script:SshCaptureCalls = @()
$script:SshCaptureOutput = ''
$script:SshCaptureError = $null
$script:StartNodeCalls = @()
$script:StartSshCalls = @()
$script:StopCalls = @()
$script:StopResult = $true
$script:NextPid = 5000
$script:FakeNodeStartsListening = $true
$script:FakeNodeExitsImmediately = $false
$script:FakeSshExitsImmediately = $false
$script:PortOwnedAtSshStart = $null

function Get-KitchenLocalSettingsPath {
  return $script:FakeSettingsPath
}

function Set-KitchenClipboardText {
  param([string]$Value)
  $script:FakeClipboard = $Value
}

function Get-KitchenSshExePath {
  return $script:FakeSshExe
}

function Get-KitchenNodeExePath {
  return $script:FakeNodeExe
}

function Invoke-KitchenSshCapture {
  param([string]$SshHost, [string]$RemoteCommand)
  $script:SshCaptureCalls += [pscustomobject]@{ SshHost = $SshHost; RemoteCommand = $RemoteCommand }
  if ($null -ne $script:SshCaptureError) {
    throw $script:SshCaptureError
  }
  return [string]$script:SshCaptureOutput
}

function Get-KitchenPortListeners {
  param([int]$Port)
  $result = @()
  foreach ($listener in $script:FakeListeners) {
    if ([int]$listener.port -eq $Port) {
      $result += [pscustomobject]@{ localAddress = [string]$listener.localAddress; owningProcess = [int]$listener.owningProcess }
    }
  }
  return $result
}

function Get-KitchenProcessSnapshot {
  param([int]$ProcessId)
  if ($script:FakeSnapshots.ContainsKey($ProcessId)) {
    return $script:FakeSnapshots[$ProcessId]
  }
  return $null
}

function New-FakeProcess {
  param([int]$ProcessId, [DateTime]$StartUtc, [bool]$Exited = $false, [int]$ExitCode = 0)
  $process = New-Object PSObject -Property @{
    Id = $ProcessId
    HasExited = $Exited
    ExitCode = $ExitCode
    StartTime = $StartUtc
  }
  $process | Add-Member -MemberType ScriptMethod -Name Kill -Value {
    $this.HasExited = $true
  }
  $process | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value {
    param([int]$TimeoutMilliseconds = 0)
    return $true
  }
  return $process
}

function Start-KitchenNodeProcess {
  param([string]$NodeExe, [string]$ScriptPath, [string]$LocalKey, [string]$LinkKey)
  $script:NextPid += 1
  $processId = $script:NextPid
  $startUtc = (Get-Date).ToUniversalTime()
  $startTicks = [string]$startUtc.Ticks
  $script:StartNodeCalls += [pscustomobject]@{
    pid = $processId
    nodeExe = $NodeExe
    scriptPath = $ScriptPath
    localKey = $LocalKey
    linkKey = $LinkKey
  }
  if ($script:FakeNodeExitsImmediately) {
    return (New-FakeProcess -ProcessId $processId -StartUtc $startUtc -Exited $true -ExitCode 1)
  }
  $commandLine = '"' + $NodeExe + '" "' + $ScriptPath + '"'
  $script:FakeSnapshots[$processId] = [pscustomobject]@{
    pid = $processId
    name = 'node'
    startTicks = $startTicks
    commandLine = $commandLine
  }
  if ($script:FakeNodeStartsListening) {
    $script:FakeListeners += [pscustomobject]@{
      port = 44319
      localAddress = '127.0.0.1'
      owningProcess = $processId
    }
  }
  return (New-FakeProcess -ProcessId $processId -StartUtc $startUtc -Exited $false -ExitCode 0)
}

function Start-KitchenSshProcess {
  param([string]$SshExe, [string]$SshHost)
  $nodeListenerFound = $false
  foreach ($listener in $script:FakeListeners) {
    if ([int]$listener.port -eq 44319 -and [string]$listener.localAddress -eq '127.0.0.1' -and $script:FakeSnapshots.ContainsKey([int]$listener.owningProcess)) {
      if ($script:FakeSnapshots[[int]$listener.owningProcess].name -eq 'node') {
        $nodeListenerFound = $true
      }
    }
  }
  $script:PortOwnedAtSshStart = $nodeListenerFound
  $script:NextPid += 1
  $processId = $script:NextPid
  $startUtc = (Get-Date).ToUniversalTime()
  $startTicks = [string]$startUtc.Ticks
  $script:StartSshCalls += [pscustomobject]@{ pid = $processId; sshExe = $SshExe; sshHost = $SshHost }
  if ($script:FakeSshExitsImmediately) {
    return (New-FakeProcess -ProcessId $processId -StartUtc $startUtc -Exited $true -ExitCode 255)
  }
  $commandLine = '"' + $SshExe + '" ' + (Format-KitchenArgumentList -ArgumentList (Get-KitchenSshForwardArguments -SshHost $SshHost))
  $script:FakeSnapshots[$processId] = [pscustomobject]@{
    pid = $processId
    name = 'ssh'
    startTicks = $startTicks
    commandLine = $commandLine
  }
  return (New-FakeProcess -ProcessId $processId -StartUtc $startUtc -Exited $false -ExitCode 0)
}

function Stop-KitchenProcessById {
  param([int]$ProcessId)
  $script:StopCalls += $ProcessId
  if (-not $script:StopResult) {
    return $false
  }
  if ($script:FakeSnapshots.ContainsKey($ProcessId)) {
    $script:FakeSnapshots.Remove($ProcessId)
  }
  $remaining = @()
  foreach ($listener in $script:FakeListeners) {
    if ([int]$listener.owningProcess -ne $ProcessId) {
      $remaining += $listener
    }
  }
  $script:FakeListeners = $remaining
  return $true
}

$script:Passed = 0
$script:Failed = 0

function Assert-True {
  param([bool]$Condition, [string]$Message)
  if (-not $Condition) {
    throw $Message
  }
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
  if (-not $threw) {
    throw ($Message + ': 预期抛出异常')
  }
  if ($Pattern -ne '' -and $errorText -notmatch $Pattern) {
    throw ($Message + ': 异常信息不符合预期')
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

function Reset-FakeEnvironment {
  $script:FakeListeners = @()
  $script:FakeSnapshots = @{}
  $script:FakeClipboard = $null
  $script:SshCaptureCalls = @()
  $script:SshCaptureOutput = ''
  $script:SshCaptureError = $null
  $script:StartNodeCalls = @()
  $script:StartSshCalls = @()
  $script:StopCalls = @()
  $script:StopResult = $true
  $script:NextPid = 5000
  $script:FakeNodeStartsListening = $true
  $script:FakeNodeExitsImmediately = $false
  $script:FakeSshExitsImmediately = $false
  $script:PortOwnedAtSshStart = $null
  $settingsDir = Split-Path -Path $script:FakeSettingsPath -Parent
  if (Test-Path -LiteralPath $settingsDir) {
    Remove-Item -LiteralPath $settingsDir -Recurse -Force
  }
  $stateRoot = Join-Path $script:FakeLocalAppData 'CookingAtlas'
  if (Test-Path -LiteralPath $stateRoot) {
    Remove-Item -LiteralPath $stateRoot -Recurse -Force
  }
}

function Set-FakeSettings {
  param(
    [string]$BaseUrl = 'http://127.0.0.1:3425',
    [string]$Token = $script:FakeLocalToken,
    [switch]$OmitToken,
    [switch]$OmitEnv
  )
  $settingsDir = Split-Path -Path $script:FakeSettingsPath -Parent
  New-Item -ItemType Directory -Path $settingsDir -Force | Out-Null
  $envObject = [ordered]@{ ANTHROPIC_BASE_URL = $BaseUrl }
  if (-not $OmitToken) {
    $envObject['ANTHROPIC_AUTH_TOKEN'] = $Token
  }
  if ($OmitEnv) {
    $json = '{"env":null}'
  } else {
    $json = ([ordered]@{ env = $envObject } | ConvertTo-Json -Depth 4)
  }
  [System.IO.File]::WriteAllText($script:FakeSettingsPath, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-FakeStatePath {
  return (Join-Path $script:FakeLocalAppData 'CookingAtlas\Lanlan\state.json')
}

function Invoke-FakeConnect {
  param([string]$HostAlias)
  $output = @(Invoke-KitchenConnect -SshHost $HostAlias)
  return ($output -join "`n")
}

try {
  Test-Case '参数与主机别名校验' {
    Assert-KitchenSshHost -Value 'test-alias_1.example'
    Assert-Throws { Assert-KitchenSshHost -Value '' } '缺少' '空主机'
    Assert-Throws { Assert-KitchenSshHost -Value '-oProxyCommand=bad' } '格式无效' '选项注入主机'
    Assert-Throws { Assert-KitchenSshHost -Value 'host name' } '格式无效' '带空格主机'
    Assert-Throws { Assert-KitchenSshHost -Value 'host;rm' } '格式无效' '带分号主机'
    Assert-Throws { Assert-KitchenSshHost -Value 'host"x' } '格式无效' '带引号主机'
  }

  Test-Case 'SSH 参数与隐藏启动属性' {
    $base = @(Get-KitchenSshBaseArguments)
    $joinedBase = $base -join ' '
    Assert-True ($joinedBase.Contains('-o BatchMode=yes')) '缺少 BatchMode=yes'
    Assert-True ($joinedBase.Contains('-o StrictHostKeyChecking=yes')) '缺少 StrictHostKeyChecking=yes'
    Assert-True ($joinedBase.Contains('-o HostKeyAlgorithms=ssh-ed25519')) '缺少 ed25519 算法限制'
    $forward = @(Get-KitchenSshForwardArguments -SshHost 'test-alias')
    $joinedForward = $forward -join ' '
    Assert-True ($joinedForward.Contains('-NT')) '缺少 -NT'
    Assert-True ($joinedForward.Contains('-o ExitOnForwardFailure=yes')) '缺少 ExitOnForwardFailure'
    Assert-True ($joinedForward.Contains('-o ServerAliveInterval=30')) '缺少 ServerAliveInterval'
    Assert-True ($joinedForward.Contains('-o ServerAliveCountMax=3')) '缺少 ServerAliveCountMax'
    Assert-True ($joinedForward.Contains('-R 127.0.0.1:44319:127.0.0.1:44319')) '缺少反向隧道参数'
    Assert-True (-not $joinedForward.Contains('3425')) '不应转发 3425'
    Assert-True (-not $joinedForward.Contains(' -L ')) '不应包含本地转发'
    Assert-Equal 'test-alias' $forward[$forward.Count - 1] '主机别名应在末尾'
    $capture = @(Get-KitchenSshCaptureArguments -SshHost 'test-alias' -RemoteCommand (Get-KitchenLinkKeyCommand))
    $joinedCapture = $capture -join ' '
    Assert-True ($joinedCapture.Contains('-o BatchMode=yes')) '采集参数缺少 BatchMode'
    Assert-True ($joinedCapture.Contains('-o StrictHostKeyChecking=yes')) '采集参数缺少 StrictHostKeyChecking'
    Assert-True ($joinedCapture.Contains('-o HostKeyAlgorithms=ssh-ed25519')) '采集参数缺少算法限制'
    $si = New-KitchenHiddenStartInfo -FilePath $script:FakeSshExe -Arguments $joinedForward
    Assert-True ($si.UseShellExecute -eq $false) 'SSH 必须 UseShellExecute=false'
    Assert-True ($si.CreateNoWindow -eq $true) 'SSH 必须 CreateNoWindow=true'
    Assert-Equal $joinedForward $si.Arguments 'SSH 参数应保持不变'
    $quoted = Format-KitchenArgumentList -ArgumentList @('ssh', 'echo a b')
    Assert-Equal 'ssh "echo a b"' $quoted '带空格参数应加引号'
  }

  Test-Case '远端命令只读取单一项' {
    $setupCommand = Get-KitchenSetupCodeCommand
    $linkCommand = Get-KitchenLinkKeyCommand
    Assert-True ($setupCommand.Contains('LANLAN_SETUP_CODE=')) '开店码命令缺少键名'
    Assert-True ($setupCommand.Contains('$HOME/lanlan-v1/runtime.env')) '开店码命令缺少固定文件'
    Assert-True ($setupCommand.Contains('-m1')) '开店码命令应只取首项'
    Assert-True (-not $setupCommand.Contains('cat ')) '开店码命令不应整文件输出'
    Assert-True (-not $setupCommand.Contains('LANLAN_AI_KEY')) '开店码命令不应读取 AI 密钥'
    Assert-True ($linkCommand.Contains('LANLAN_AI_KEY=')) '密钥命令缺少键名'
    Assert-True ($linkCommand.Contains('$HOME/lanlan-v1/runtime.env')) '密钥命令缺少固定文件'
    Assert-True ($linkCommand.Contains('-m1')) '密钥命令应只取首项'
    Assert-True (-not $linkCommand.Contains('cat ')) '密钥命令不应整文件输出'
    Assert-True (-not $linkCommand.Contains('LANLAN_SETUP_CODE')) '密钥命令不应读取开店码'
  }

  Test-Case '本机配置仅接受回环 3425' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $token = Get-KitchenLocalKey
    Assert-True ($token -eq $script:FakeLocalToken) '应读取本机令牌'
    Set-FakeSettings -BaseUrl 'http://localhost:3425/'
    $token = Get-KitchenLocalKey
    Assert-True ($token -eq $script:FakeLocalToken) 'localhost 3425 应接受'
    Set-FakeSettings -BaseUrl 'http://127.0.0.1:3426'
    Assert-Throws { Get-KitchenLocalKey } '回环 3425' '错误端口应拒绝'
    Set-FakeSettings -BaseUrl 'http://example.invalid:3425'
    Assert-Throws { Get-KitchenLocalKey } '回环 3425' '非回环主机应拒绝'
    Set-FakeSettings -BaseUrl 'http://127.0.0.1:3425@example.invalid'
    Assert-Throws { Get-KitchenLocalKey } '回环 3425' '伪造用户信息应拒绝'
    Set-FakeSettings -OmitToken
    Assert-Throws { Get-KitchenLocalKey } 'ANTHROPIC_AUTH_TOKEN' '缺少令牌应拒绝'
    Set-FakeSettings -OmitEnv
    Assert-Throws { Get-KitchenLocalKey } 'env' '缺少 env 应拒绝'
    $settingsDir = Split-Path -Path $script:FakeSettingsPath -Parent
    $null = New-Item -ItemType Directory -Path $settingsDir -Force
    [System.IO.File]::WriteAllText($script:FakeSettingsPath, '{bad json', (New-Object System.Text.UTF8Encoding($false)))
    Assert-Throws { Get-KitchenLocalKey } '合法 JSON' '损坏 JSON 应拒绝'
    Remove-Item -LiteralPath $script:FakeSettingsPath -Force
    Assert-Throws { Get-KitchenLocalKey } '未找到' '缺少配置应拒绝'
  }

  Test-Case 'Node 启动信息只带两个凭据环境变量' {
    $savedMarker = $env:LANLAN_KITCHEN_SELFTEST_PARENT_ONLY
    try {
      $env:LANLAN_KITCHEN_SELFTEST_PARENT_ONLY = 'fake-parent-marker'
      $psi = New-KitchenNodeStartInfo -NodeExe $script:FakeNodeExe -ScriptPath 'C:\repo\apps\lanlan\scripts\kitchen-ai.mjs' -LocalKey $script:FakeLocalToken -LinkKey $script:FakeLinkKey
      Assert-True ($psi.UseShellExecute -eq $false) 'Node 必须 UseShellExecute=false'
      Assert-True ($psi.CreateNoWindow -eq $true) 'Node 必须 CreateNoWindow=true'
      Assert-Equal ('"' + 'C:\repo\apps\lanlan\scripts\kitchen-ai.mjs' + '"') $psi.Arguments 'Node 参数只应包含脚本路径'
      Assert-True (-not $psi.Arguments.Contains($script:FakeLocalToken)) '命令行不应含本地令牌'
      Assert-True (-not $psi.Arguments.Contains($script:FakeLinkKey)) '命令行不应含链路密钥'
      $keys = @($psi.EnvironmentVariables.Keys | Sort-Object)
      Assert-Equal 3 $keys.Count '子进程环境应清空后仅保留运行必需项与两个凭据'
      Assert-True ($keys -contains 'LANLAN_LOCAL_KEY') '缺少 LANLAN_LOCAL_KEY'
      Assert-True ($keys -contains 'LANLAN_LINK_KEY') '缺少 LANLAN_LINK_KEY'
      Assert-True ($keys -contains 'SystemRoot') '缺少 SystemRoot'
      Assert-True (-not ($keys -contains 'ANTHROPIC_AUTH_TOKEN')) '不应继承 ANTHROPIC_AUTH_TOKEN'
      Assert-True (-not ($keys -contains 'ANTHROPIC_BASE_URL')) '不应继承 ANTHROPIC_BASE_URL'
      Assert-True (-not ($keys -contains 'LANLAN_KITCHEN_SELFTEST_PARENT_ONLY')) '不应继承父进程其它环境变量'
      Assert-True ($psi.EnvironmentVariables['LANLAN_LOCAL_KEY'] -eq $script:FakeLocalToken) '本地令牌应传入子进程'
      Assert-True ($psi.EnvironmentVariables['LANLAN_LINK_KEY'] -eq $script:FakeLinkKey) '链路密钥应传入子进程'
    } finally {
      $env:LANLAN_KITCHEN_SELFTEST_PARENT_ONLY = $savedMarker
    }
  }

  Test-Case 'CopySetup 复制开店码且不回显' {
    Reset-FakeEnvironment
    $script:SshCaptureOutput = $script:FakeSetupCode + "`r`n"
    $output = @(Invoke-KitchenCopySetup -SshHost 'test-alias') -join "`n"
    Assert-True ($script:FakeClipboard -eq $script:FakeSetupCode) '剪贴板应得到开店码'
    Assert-True (-not $output.Contains($script:FakeSetupCode)) '输出不得包含开店码'
    Assert-True ($output.Contains('剪贴板')) '应有简短提示'
    Assert-Equal 1 $script:SshCaptureCalls.Count '应只发起一次远端读取'
    Assert-Equal (Get-KitchenSetupCodeCommand) $script:SshCaptureCalls[0].RemoteCommand '应读取开店码项'
    Assert-Equal 'test-alias' $script:SshCaptureCalls[0].SshHost '主机别名应传入'

    $badValues = @(
      '0123456789abcde',
      '0123456789abcdef0',
      '0123456789ABCDEF',
      '0123456789abcdeg',
      "0123456789abcdef`nextra",
      ''
    )
    foreach ($bad in $badValues) {
      $script:FakeClipboard = $null
      $script:SshCaptureOutput = $bad + "`n"
      Assert-Throws { Invoke-KitchenCopySetup -SshHost 'test-alias' } '开店码' '非法开店码应拒绝' $bad
      Assert-True ($null -eq $script:FakeClipboard) '非法开店码不得写入剪贴板'
    }
  }

  Test-Case '远端 AI 密钥校验' {
    Reset-FakeEnvironment
    $script:SshCaptureOutput = $script:FakeLinkKey + "`r`n"
    $value = Get-KitchenRemoteLinkKey -SshHost 'test-alias'
    Assert-True ($value -eq $script:FakeLinkKey) '应读取 64 位 hex 密钥'
    Assert-True ($script:SshCaptureCalls[0].RemoteCommand -eq (Get-KitchenLinkKeyCommand)) '应只读取 LANLAN_AI_KEY'
    $badLink = ('a' * 63)
    $script:SshCaptureOutput = $badLink + "`n"
    Assert-Throws { Get-KitchenRemoteLinkKey -SshHost 'test-alias' } 'LANLAN_AI_KEY' '长度不足应拒绝' $badLink
    $script:SshCaptureOutput = ('g' * 64) + "`n"
    Assert-Throws { Get-KitchenRemoteLinkKey -SshHost 'test-alias' } 'LANLAN_AI_KEY' '非 hex 应拒绝' ('g' * 64)
    $script:SshCaptureOutput = $script:FakeLinkKey + "`nextra`n"
    Assert-Throws { Get-KitchenRemoteLinkKey -SshHost 'test-alias' } 'LANLAN_AI_KEY' '多行输出应拒绝' $script:FakeLinkKey
  }

  Test-Case 'Connect 首次启动顺序、状态与不回显' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`r`n"
    $output = Invoke-FakeConnect -HostAlias 'test-alias'
    Assert-Equal 1 $script:StartNodeCalls.Count '应启动一次 Node'
    Assert-Equal 1 $script:StartSshCalls.Count '应启动一次 SSH'
    Assert-Equal 1 $script:SshCaptureCalls.Count '应读取一次远端密钥'
    Assert-True ($script:StartNodeCalls[0].localKey -eq $script:FakeLocalToken) '本地令牌应传入 Node'
    Assert-True ($script:StartNodeCalls[0].linkKey -eq $script:FakeLinkKey) '远端密钥应传入 Node'
    Assert-Equal 'test-alias' $script:StartSshCalls[0].sshHost 'SSH 主机别名应正确'
    $nodePid = [int]$script:StartNodeCalls[0].pid
    Assert-True (Test-KitchenPortOwnedByProcess -Port 44319 -ProcessId $nodePid) '端口应归属本次 Node PID'
    Assert-True ($script:PortOwnedAtSshStart -eq $true) 'SSH 必须在确认端口归属后启动'
    Assert-True (-not $output.Contains($script:FakeLocalToken)) '输出不得包含本地令牌'
    Assert-True (-not $output.Contains($script:FakeLinkKey)) '输出不得包含链路密钥'
    Assert-True (-not $output.Contains($script:FakeSetupCode)) '输出不得包含开店码'
    Assert-True ($output.Contains('就绪')) '应输出就绪提示'
    Assert-True ($output.Contains('已启动')) '应标明已启动'
    $expectedStatePath = Join-Path $script:FakeLocalAppData 'CookingAtlas\Lanlan\state.json'
    Assert-Equal $expectedStatePath (Get-KitchenStatePath) '状态文件应位于 LOCALAPPDATA 指定目录'
    Assert-True (Test-Path -LiteralPath $expectedStatePath -PathType Leaf) '状态文件应创建'
    $stateRaw = [System.IO.File]::ReadAllText($expectedStatePath)
    Assert-True (-not $stateRaw.Contains($script:FakeLocalToken)) '状态文件不得包含本地令牌'
    Assert-True (-not $stateRaw.Contains($script:FakeLinkKey)) '状态文件不得包含链路密钥'
    Assert-True (-not $stateRaw.Contains($script:FakeSetupCode)) '状态文件不得包含开店码'
    $stateObj = $stateRaw | ConvertFrom-Json
    Assert-Equal 'test-alias' ([string]$stateObj.host) '状态应记录主机标识'
    Assert-Equal $nodePid ([int]$stateObj.node.pid) '状态应记录 Node PID'
    Assert-Equal ([int]$script:StartSshCalls[0].pid) ([int]$stateObj.ssh.pid) '状态应记录 SSH PID'
  }

  Test-Case 'Connect 重复执行复用 Node 并安全重连 SSH' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $nodePid = [int]$script:StartNodeCalls[0].pid
    $oldSshPid = [int]$script:StartSshCalls[0].pid
    $script:SshCaptureCalls = @()
    $script:StartNodeCalls = @()
    $script:StartSshCalls = @()
    $script:StopCalls = @()
    $output = Invoke-FakeConnect -HostAlias 'test-alias'
    Assert-Equal 0 $script:StartNodeCalls.Count 'Node 健康时应复用'
    Assert-Equal 0 $script:SshCaptureCalls.Count '复用 Node 时不应重新读取远端密钥'
    Assert-Equal 1 $script:StartSshCalls.Count 'SSH 应安全重连'
    Assert-True ($script:StopCalls.Count -eq 1 -and [int]$script:StopCalls[0] -eq $oldSshPid) '应只停止旧 SSH'
    Assert-True (Test-KitchenPortOwnedByProcess -Port 44319 -ProcessId $nodePid) 'Node 应继续监听端口'
    Assert-True (-not $script:FakeSnapshots.ContainsKey($oldSshPid)) '旧 SSH 记录应移除'
    $newSshPid = [int]$script:StartSshCalls[0].pid
    Assert-True ($script:FakeSnapshots.ContainsKey($newSshPid)) '新 SSH 应运行'
    Assert-True ($output.Contains('已复用')) '应标明复用 Node'
    Assert-True (-not $output.Contains($script:FakeLocalToken)) '输出不得包含本地令牌'
    Assert-True (-not $output.Contains($script:FakeLinkKey)) '输出不得包含链路密钥'
  }

  Test-Case 'Connect 在 SSH 掉线后仅重连 SSH' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $nodePid = [int]$script:StartNodeCalls[0].pid
    $sshPid = [int]$script:StartSshCalls[0].pid
    $script:FakeSnapshots.Remove($sshPid)
    $script:SshCaptureCalls = @()
    $script:StartNodeCalls = @()
    $script:StartSshCalls = @()
    $script:StopCalls = @()
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    Assert-Equal 0 $script:StartNodeCalls.Count 'Node 应复用'
    Assert-Equal 0 $script:SshCaptureCalls.Count '不应读取远端密钥'
    Assert-Equal 1 $script:StartSshCalls.Count '应重连 SSH'
    Assert-Equal 0 $script:StopCalls.Count '已退出的 SSH 无需结束'
    Assert-True ($script:FakeSnapshots.ContainsKey($nodePid)) 'Node 应保持运行'
  }

  Test-Case 'Connect 在 Node 异常退出后重建并重连' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $oldNodePid = [int]$script:StartNodeCalls[0].pid
    $oldSshPid = [int]$script:StartSshCalls[0].pid
    $script:FakeSnapshots.Remove($oldNodePid)
    $remaining = @()
    foreach ($listener in $script:FakeListeners) {
      if ([int]$listener.owningProcess -ne $oldNodePid) { $remaining += $listener }
    }
    $script:FakeListeners = $remaining
    $script:SshCaptureCalls = @()
    $script:StartNodeCalls = @()
    $script:StartSshCalls = @()
    $script:StopCalls = @()
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    Assert-Equal 1 $script:StartNodeCalls.Count '应重新启动 Node'
    Assert-Equal 1 $script:SshCaptureCalls.Count '重建 Node 应重新读取远端密钥'
    Assert-Equal 1 $script:StartSshCalls.Count '应重连 SSH'
    Assert-True ($script:StopCalls.Count -eq 1 -and [int]$script:StopCalls[0] -eq $oldSshPid) '应停止旧 SSH'
    Assert-True ($script:StartNodeCalls[0].pid -ne $oldNodePid) '新 Node PID 应不同'
  }

  Test-Case 'Connect 遇到未知端口占用时拒绝且不改动' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $script:FakeListeners += [pscustomobject]@{ port = 44319; localAddress = '127.0.0.1'; owningProcess = 9999 }
    Assert-Throws { Invoke-KitchenConnect -SshHost 'test-alias' } '占用' '未知监听应拒绝'
    Assert-Equal 0 $script:StartNodeCalls.Count '不得启动 Node'
    Assert-Equal 0 $script:StartSshCalls.Count '不得启动 SSH'
    Assert-Equal 0 $script:StopCalls.Count '不得结束未知进程'
    Assert-Equal 0 $script:SshCaptureCalls.Count '端口被占时不应读取远端密钥'
    Assert-True (-not (Test-Path -LiteralPath (Get-FakeStatePath))) '不得写入状态文件'
  }

  Test-Case 'Connect 在主机切换时停止已验证旧进程' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias-a'
    $oldNodePid = [int]$script:StartNodeCalls[0].pid
    $oldSshPid = [int]$script:StartSshCalls[0].pid
    $script:SshCaptureCalls = @()
    $script:StartNodeCalls = @()
    $script:StartSshCalls = @()
    $script:StopCalls = @()
    $null = Invoke-FakeConnect -HostAlias 'test-alias-b'
    Assert-True ($script:StopCalls -contains $oldSshPid) '应停止旧 SSH'
    Assert-True ($script:StopCalls -contains $oldNodePid) '应停止旧 Node'
    Assert-Equal 1 $script:StartNodeCalls.Count '应启动新 Node'
    Assert-Equal 1 $script:StartSshCalls.Count '应启动新 SSH'
    Assert-Equal 'test-alias-b' $script:StartSshCalls[0].sshHost '应使用新主机'
    $stateObj = [System.IO.File]::ReadAllText((Get-FakeStatePath)) | ConvertFrom-Json
    Assert-Equal 'test-alias-b' ([string]$stateObj.host) '状态主机应更新'
  }

  Test-Case 'Connect 在 Node 提前退出时清理且不落状态' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $script:FakeNodeExitsImmediately = $true
    Assert-Throws { Invoke-KitchenConnect -SshHost 'test-alias' } '提前退出' 'Node 退出应报错'
    Assert-Equal 0 $script:StartSshCalls.Count 'Node 未就绪不得启动 SSH'
    Assert-True (-not (Test-Path -LiteralPath (Get-FakeStatePath))) '失败时不得写入状态文件'
  }

  Test-Case 'Connect 在 SSH 启动失败时保留已记录 Node' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $script:FakeSshExitsImmediately = $true
    Assert-Throws { Invoke-KitchenConnect -SshHost 'test-alias' } 'SSH 隧道进程启动失败' 'SSH 退出应报错'
    $stateObj = [System.IO.File]::ReadAllText((Get-FakeStatePath)) | ConvertFrom-Json
    Assert-Equal ([int]$script:StartNodeCalls[0].pid) ([int]$stateObj.node.pid) 'Node 应保留在状态中'
    Assert-True ($null -eq $stateObj.ssh) '失败 SSH 不得写入状态'
  }

  Test-Case 'Status 显示健康与异常' {
    Reset-FakeEnvironment
    $output = @(Invoke-KitchenStatus) -join "`n"
    Assert-True ($output.Contains('未运行')) '无状态应显示未运行'
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $nodePid = [int]$script:StartNodeCalls[0].pid
    $sshPid = [int]$script:StartSshCalls[0].pid
    $status = @(Invoke-KitchenStatus) -join "`n"
    Assert-True ($status.Contains('健康')) '健康状态应显示健康'
    Assert-True ($status.Contains([string]$nodePid)) '应显示 Node PID'
    Assert-True ($status.Contains([string]$sshPid)) '应显示 SSH PID'
    Assert-True ($status.Contains('127.0.0.1:44319')) '应显示监听地址'
    Assert-True (-not $status.Contains($script:FakeLocalToken)) '状态不得泄露本地令牌'
    Assert-True (-not $status.Contains($script:FakeLinkKey)) '状态不得泄露链路密钥'
    $script:FakeListeners = @()
    $statusBad = @(Invoke-KitchenStatus) -join "`n"
    Assert-True ($statusBad.Contains('异常')) '端口丢失应显示异常'
    Assert-True ($statusBad.Contains('未监听')) '应说明未监听'
  }

  Test-Case 'Stop 只停止 PID 与启动时刻及命令行均匹配的进程' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $nodePid = [int]$script:StartNodeCalls[0].pid
    $sshPid = [int]$script:StartSshCalls[0].pid
    $script:StopCalls = @()
    $output = @(Invoke-KitchenStop) -join "`n"
    Assert-Equal 2 $script:StopCalls.Count '应停止两个受管进程'
    Assert-Equal $sshPid ([int]$script:StopCalls[0]) '应先停止 SSH'
    Assert-Equal $nodePid ([int]$script:StopCalls[1]) '应停止 Node'
    Assert-True (-not $script:FakeSnapshots.ContainsKey($nodePid)) 'Node 记录应清理'
    Assert-True (-not $script:FakeSnapshots.ContainsKey($sshPid)) 'SSH 记录应清理'
    Assert-True (-not (Test-Path -LiteralPath (Get-FakeStatePath))) '状态文件应移除'
    Assert-True ($output.Contains('已停止')) '应输出已停止'
    Assert-True (-not $output.Contains($script:FakeLocalToken)) '停止输出不得含本地令牌'
    Assert-True (-not $output.Contains($script:FakeLinkKey)) '停止输出不得含链路密钥'
    $script:StopCalls = @()
    $again = @(Invoke-KitchenStop) -join "`n"
    Assert-Equal 0 $script:StopCalls.Count '再次停止不应结束进程'
    Assert-True ($again.Contains('无需停止')) '应提示无需停止'
  }

  Test-Case 'Stop 遇到 PID 被复用或命令行不匹配时不结束' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $nodePid = [int]$script:StartNodeCalls[0].pid
    $sshPid = [int]$script:StartSshCalls[0].pid
    $script:FakeSnapshots[$nodePid].startTicks = '12345'
    $script:FakeSnapshots[$sshPid].commandLine = 'ssh.exe some other command'
    $script:StopCalls = @()
    $output = @(Invoke-KitchenStop) -join "`n"
    Assert-Equal 0 $script:StopCalls.Count '校验不通过不得结束进程'
    Assert-True ($output.Contains('记录已失效')) '应提示记录失效'
    Assert-True ($script:FakeSnapshots.ContainsKey($nodePid)) '不匹配进程应保留'
    Assert-True ($script:FakeSnapshots.ContainsKey($sshPid)) '不匹配进程应保留'
    Assert-True (-not (Test-Path -LiteralPath (Get-FakeStatePath))) '失效记录应清理'
  }

  Test-Case 'Stop 失败时保留状态以便重试' {
    Reset-FakeEnvironment
    Set-FakeSettings
    $script:SshCaptureOutput = $script:FakeLinkKey + "`n"
    $null = Invoke-FakeConnect -HostAlias 'test-alias'
    $script:StopCalls = @()
    $script:StopResult = $false
    Assert-Throws { Invoke-KitchenStop } '停止失败' '停止失败应报错'
    Assert-True (Test-Path -LiteralPath (Get-FakeStatePath) -PathType Leaf) '失败后状态文件应保留'
    $stateObj = [System.IO.File]::ReadAllText((Get-FakeStatePath)) | ConvertFrom-Json
    Assert-True ($null -ne $stateObj.node) '失败 Node 记录应保留'
    Assert-True ($null -ne $stateObj.ssh) '失败 SSH 记录应保留'
  }

  Test-Case '状态文件损坏时拒绝且不结束进程' {
    Reset-FakeEnvironment
    $statePath = Get-FakeStatePath
    $stateDir = Split-Path -Path $statePath -Parent
    New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    [System.IO.File]::WriteAllText($statePath, 'not-json', (New-Object System.Text.UTF8Encoding($false)))
    Assert-Throws { Invoke-KitchenStatus } '状态文件损坏' '损坏状态应拒绝'
    $script:StopCalls = @()
    Assert-Throws { Invoke-KitchenStop } '状态文件损坏' 'Stop 遇到损坏状态应拒绝'
    Assert-Equal 0 $script:StopCalls.Count '损坏状态不得结束任何进程'
  }
} finally {
  $env:LOCALAPPDATA = $script:OriginalLocalAppData
  $env:LANLAN_KITCHEN_SELFTEST_PARENT_ONLY = $script:OriginalParentMarker
  Remove-Item -LiteralPath $script:TestRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output ('自测结果: ' + $script:Passed + ' 通过, ' + $script:Failed + ' 失败')
if ($script:Failed -gt 0) {
  exit 1
}
exit 0
