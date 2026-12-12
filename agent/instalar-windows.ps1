param(
  [string]$Servidor = "",
  [string]$Codigo = ""
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DefaultInstallDir = "C:\pos-agent"
$ConfigFile = Join-Path $env:USERPROFILE ".pos-agent.json"
$TaskName = "POS-Agente-Local"
$StartupVbs = Join-Path ([Environment]::GetFolderPath("Startup")) "Agente-POS.vbs"

function Get-NodeExe {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @(
    "$env:ProgramFiles\nodejs\node.exe",
    "${env:ProgramFiles(x86)}\nodejs\node.exe",
    "$env:LOCALAPPDATA\Programs\nodejs\node.exe"
  )) {
    if (Test-Path $candidate) { return $candidate }
  }
  return $null
}

function Get-NodeMajor([string]$nodeExe) {
  if (-not $nodeExe) { return 0 }
  try {
    $v = (& $nodeExe -v) 2>$null
    if ($v -match '^v(\d+)\.') { return [int]$Matches[1] }
  } catch {}
  return 0
}

function Stop-RunningAgents {
  try {
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -like "*pos-agent.js*" } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } catch {}
}

function Test-AgentAlive([int]$port = 17800) {
  try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:$port/status" -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
    return $res.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Get-SavedConfig {
  if (Test-Path $ConfigFile) {
    try { return (Get-Content $ConfigFile -Raw | ConvertFrom-Json) } catch {}
  }
  return $null
}

# ─── Ventana principal ───────────────────────────────────────────────────────
$form = New-Object System.Windows.Forms.Form
$form.Text = "Instalador del Agente Local POS"
$form.Size = New-Object System.Drawing.Size(560, 520)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)
$form.BackColor = [System.Drawing.Color]::White

$title = New-Object System.Windows.Forms.Label
$title.Text = "Agente Local del POS (Ticketera, Cajon, Balanza y Datafono)"
$title.Font = New-Object System.Drawing.Font("Segoe UI", 11.5, [System.Drawing.FontStyle]::Bold)
$title.Location = New-Object System.Drawing.Point(20, 16)
$title.Size = New-Object System.Drawing.Size(510, 26)
$form.Controls.Add($title)

$subtitle = New-Object System.Windows.Forms.Label
$subtitle.Text = "Instala el agente en segundo plano, vincula la caja con el ERP y lo deja arrancando solo con Windows."
$subtitle.ForeColor = [System.Drawing.Color]::FromArgb(90, 98, 110)
$subtitle.Location = New-Object System.Drawing.Point(20, 44)
$subtitle.Size = New-Object System.Drawing.Size(510, 34)
$form.Controls.Add($subtitle)

# Estado de Node.js y agente
$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Location = New-Object System.Drawing.Point(20, 84)
$lblStatus.Size = New-Object System.Drawing.Size(370, 22)
$form.Controls.Add($lblStatus)

$btnInstallNode = New-Object System.Windows.Forms.Button
$btnInstallNode.Text = "Instalar Node.js"
$btnInstallNode.Location = New-Object System.Drawing.Point(398, 80)
$btnInstallNode.Size = New-Object System.Drawing.Size(128, 28)
$btnInstallNode.Visible = $false
$form.Controls.Add($btnInstallNode)

# Carpeta
$lblDir = New-Object System.Windows.Forms.Label
$lblDir.Text = "Carpeta de instalacion:"
$lblDir.Location = New-Object System.Drawing.Point(20, 120)
$lblDir.Size = New-Object System.Drawing.Size(180, 20)
$form.Controls.Add($lblDir)

$txtDir = New-Object System.Windows.Forms.TextBox
$txtDir.Text = $DefaultInstallDir
$txtDir.Location = New-Object System.Drawing.Point(20, 142)
$txtDir.Size = New-Object System.Drawing.Size(506, 26)
$form.Controls.Add($txtDir)

# Servidor
$lblServer = New-Object System.Windows.Forms.Label
$lblServer.Text = "Direccion del servidor ERP (ej. http://localhost:3000 o https://erp.miempresa.com):"
$lblServer.Location = New-Object System.Drawing.Point(20, 178)
$lblServer.Size = New-Object System.Drawing.Size(506, 20)
$form.Controls.Add($lblServer)

$saved = Get-SavedConfig
$txtServer = New-Object System.Windows.Forms.TextBox
$txtServer.Text = if ($Servidor) { $Servidor } elseif ($saved -and $saved.server) { $saved.server } else { "http://localhost:3000" }
$txtServer.Location = New-Object System.Drawing.Point(20, 200)
$txtServer.Size = New-Object System.Drawing.Size(506, 26)
$form.Controls.Add($txtServer)

# Codigo
$lblCode = New-Object System.Windows.Forms.Label
$lblCode.Text = "Codigo de vinculacion (ERP -> Cajas -> Dispositivos; dejalo vacio si ya esta vinculada):"
$lblCode.Location = New-Object System.Drawing.Point(20, 236)
$lblCode.Size = New-Object System.Drawing.Size(506, 20)
$form.Controls.Add($lblCode)

$txtCode = New-Object System.Windows.Forms.TextBox
$txtCode.Text = $Codigo
$txtCode.CharacterCasing = "Upper"
$txtCode.Location = New-Object System.Drawing.Point(20, 258)
$txtCode.Size = New-Object System.Drawing.Size(260, 26)
$form.Controls.Add($txtCode)

$lblLinked = New-Object System.Windows.Forms.Label
$lblLinked.Location = New-Object System.Drawing.Point(290, 261)
$lblLinked.Size = New-Object System.Drawing.Size(236, 22)
$lblLinked.ForeColor = [System.Drawing.Color]::FromArgb(22, 101, 52)
if ($saved -and $saved.terminal) {
  $lblLinked.Text = "Vinculada: $($saved.terminal.code)"
}
$form.Controls.Add($lblLinked)

# Opciones
$chkAutostart = New-Object System.Windows.Forms.CheckBox
$chkAutostart.Text = "Iniciar automaticamente al encender Windows (en segundo plano)"
$chkAutostart.Checked = $true
$chkAutostart.Location = New-Object System.Drawing.Point(20, 296)
$chkAutostart.Size = New-Object System.Drawing.Size(506, 24)
$form.Controls.Add($chkAutostart)

$chkDesktop = New-Object System.Windows.Forms.CheckBox
$chkDesktop.Text = "Crear accesos directos en el Escritorio (Iniciar y Probar ticketera)"
$chkDesktop.Checked = $true
$chkDesktop.Location = New-Object System.Drawing.Point(20, 322)
$chkDesktop.Size = New-Object System.Drawing.Size(506, 24)
$form.Controls.Add($chkDesktop)

# Consola de salida
$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Multiline = $true
$txtLog.ReadOnly = $true
$txtLog.ScrollBars = "Vertical"
$txtLog.BackColor = [System.Drawing.Color]::FromArgb(248, 250, 252)
$txtLog.Font = New-Object System.Drawing.Font("Consolas", 8.5)
$txtLog.Location = New-Object System.Drawing.Point(20, 354)
$txtLog.Size = New-Object System.Drawing.Size(506, 82)
$form.Controls.Add($txtLog)

# Botones
$btnInstall = New-Object System.Windows.Forms.Button
$btnInstall.Text = "Instalar y encender agente"
$btnInstall.BackColor = [System.Drawing.Color]::FromArgb(37, 99, 235)
$btnInstall.ForeColor = [System.Drawing.Color]::White
$btnInstall.FlatStyle = "Flat"
$btnInstall.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$btnInstall.Location = New-Object System.Drawing.Point(20, 446)
$btnInstall.Size = New-Object System.Drawing.Size(210, 34)
$form.Controls.Add($btnInstall)

$btnTestPrint = New-Object System.Windows.Forms.Button
$btnTestPrint.Text = "Probar ticketera"
$btnTestPrint.Location = New-Object System.Drawing.Point(240, 446)
$btnTestPrint.Size = New-Object System.Drawing.Size(130, 34)
$form.Controls.Add($btnTestPrint)

$btnUninstall = New-Object System.Windows.Forms.Button
$btnUninstall.Text = "Desinstalar"
$btnUninstall.Location = New-Object System.Drawing.Point(380, 446)
$btnUninstall.Size = New-Object System.Drawing.Size(146, 34)
$form.Controls.Add($btnUninstall)

function Write-Log([string]$msg) {
  $txtLog.AppendText("$msg`r`n")
  $txtLog.SelectionStart = $txtLog.TextLength
  $txtLog.ScrollToCaret()
  [System.Windows.Forms.Application]::DoEvents()
}

function Refresh-NodeStatus {
  $nodeExe = Get-NodeExe
  $major = Get-NodeMajor $nodeExe
  $savedNow = Get-SavedConfig
  $port = if ($savedNow -and $savedNow.config -and $savedNow.config.agent_port) { [int]$savedNow.config.agent_port } else { 17800 }
  $alive = Test-AgentAlive $port

  if ($major -ge 18) {
    $ver = (& $nodeExe -v)
    $state = if ($alive) { "Agente EN LINEA en 127.0.0.1:$port" } else { "Agente apagado" }
    $lblStatus.Text = "Node.js $ver listo · $state"
    $lblStatus.ForeColor = if ($alive) { [System.Drawing.Color]::FromArgb(22, 101, 52) } else { [System.Drawing.Color]::FromArgb(51, 65, 85) }
    $btnInstallNode.Visible = $false
    $btnInstall.Enabled = $true
  } else {
    $lblStatus.Text = "Falta Node.js 18 o superior para ejecutar el agente."
    $lblStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 28, 28)
    $btnInstallNode.Visible = $true
    $btnInstall.Enabled = $false
  }
}

$btnInstallNode.Add_Click({
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    Write-Log "Instalando Node.js LTS con winget..."
    $proc = Start-Process -FilePath "winget" -ArgumentList "install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements" -Wait -PassThru
    if ($proc.ExitCode -eq 0) {
      Write-Log "Node.js instalado. Verificando..."
      Refresh-NodeStatus
      return
    }
  }
  Write-Log "Abriendo https://nodejs.org para descargar Node.js LTS..."
  Start-Process "https://nodejs.org/es/download"
})

$btnInstall.Add_Click({
  $nodeExe = Get-NodeExe
  if ((Get-NodeMajor $nodeExe) -lt 18) {
    [System.Windows.Forms.MessageBox]::Show("Primero instala Node.js 18 o superior.", "Node.js requerido", "OK", "Warning") | Out-Null
    return
  }

  $targetDir = $txtDir.Text.Trim()
  if (-not $targetDir) { $targetDir = $DefaultInstallDir }
  $serverUrl = $txtServer.Text.Trim().TrimEnd('/')
  $pairCode = $txtCode.Text.Trim().ToUpper()

  $btnInstall.Enabled = $false
  try {
    Write-Log "Deteniendo agentes previos..."
    Stop-RunningAgents

    if (-not (Test-Path $targetDir)) {
      New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    }

    Write-Log "Copiando archivos del agente a $targetDir..."
    foreach ($file in @("pos-agent.js", "escpos.js", "scale.js", "card.js", "package.json", "README.md")) {
      $src = Join-Path $SourceDir $file
      if (Test-Path $src) {
        Copy-Item -Path $src -Destination (Join-Path $targetDir $file) -Force
      }
    }

    # Launcher oculto (sin ventana negra de consola)
    $vbsPath = Join-Path $targetDir "iniciar-agente-oculto.vbs"
    $logFile = Join-Path $targetDir "agente.log"
    $vbsContent = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$targetDir"
sh.Run "cmd /c ""$nodeExe"" ""$targetDir\pos-agent.js"" >> ""$logFile"" 2>&1", 0, False
"@
    Set-Content -Path $vbsPath -Value $vbsContent -Encoding ASCII

    Set-Content -Path (Join-Path $targetDir "Iniciar-Agente-POS.bat") -Value "@echo off`r`nwscript.exe `"$vbsPath`"`r`n" -Encoding ASCII
    Set-Content -Path (Join-Path $targetDir "Detener-Agente-POS.bat") -Value "@echo off`r`npowershell -NoProfile -Command `"Get-CimInstance Win32_Process -Filter \`"Name='node.exe'\`" | Where-Object { `$_.CommandLine -like '*pos-agent.js*' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force }`"`r`n" -Encoding ASCII
    Set-Content -Path (Join-Path $targetDir "Probar-Ticketera.bat") -Value "@echo off`r`ncd /d `"$targetDir`"`r`n`"$nodeExe`" pos-agent.js probar`r`npause`r`n" -Encoding ASCII

    if ($pairCode) {
      if (-not ($serverUrl -match '^https?://')) {
        [System.Windows.Forms.MessageBox]::Show("Escribe la direccion completa del servidor (con http:// o https://).", "Servidor no valido", "OK", "Warning") | Out-Null
        return
      }
      Write-Log "Vinculando caja con $serverUrl..."
      Push-Location $targetDir
      try {
        $pairOut = & $nodeExe "pos-agent.js" "vincular" "--servidor" $serverUrl "--codigo" $pairCode 2>&1
        $pairExit = $LASTEXITCODE
      } finally {
        Pop-Location
      }
      foreach ($line in $pairOut) { Write-Log "$line" }
      if ($pairExit -ne 0) {
        [System.Windows.Forms.MessageBox]::Show("No se pudo vincular la caja. Revisa la salida en pantalla y verifica que el codigo no haya vencido.", "Error de vinculacion", "OK", "Error") | Out-Null
        return
      }
      $txtCode.Text = ""
    } elseif (-not (Test-Path $ConfigFile)) {
      [System.Windows.Forms.MessageBox]::Show("Esta PC aun no esta vinculada. Ingresa el codigo de vinculacion del ERP.", "Falta codigo", "OK", "Warning") | Out-Null
      return
    }

    if ($chkAutostart.Checked) {
      Write-Log "Configurando inicio automatico con Windows..."
      $taskOk = $false
      try {
        $tr = "wscript.exe `"$vbsPath`""
        & schtasks.exe /Create /F /SC ONLOGON /TN $TaskName /TR $tr | Out-Null
        if ($LASTEXITCODE -eq 0) { $taskOk = $true }
      } catch {}
      if (-not $taskOk) {
        Copy-Item -Path $vbsPath -Destination $StartupVbs -Force
        Write-Log "Inicio automatico configurado en carpeta Inicio de Windows."
      } else {
        if (Test-Path $StartupVbs) { Remove-Item $StartupVbs -Force -ErrorAction SilentlyContinue }
        Write-Log "Tarea programada '$TaskName' registrada."
      }
    }

    if ($chkDesktop.Checked) {
      $desktop = [Environment]::GetFolderPath("Desktop")
      $shell = New-Object -ComObject WScript.Shell
      $sc1 = $shell.CreateShortcut((Join-Path $desktop "Iniciar Agente POS.lnk"))
      $sc1.TargetPath = "wscript.exe"
      $sc1.Arguments = "`"$vbsPath`""
      $sc1.WorkingDirectory = $targetDir
      $sc1.Save()

      $sc2 = $shell.CreateShortcut((Join-Path $desktop "Probar Ticketera POS.lnk"))
      $sc2.TargetPath = Join-Path $targetDir "Probar-Ticketera.bat"
      $sc2.WorkingDirectory = $targetDir
      $sc2.Save()
      Write-Log "Accesos directos creados en el Escritorio."
    }

    Write-Log "Encendiendo el agente en segundo plano..."
    Start-Process -FilePath "wscript.exe" -ArgumentList "`"$vbsPath`"" -WorkingDirectory $targetDir

    $savedNow = Get-SavedConfig
    $port = if ($savedNow -and $savedNow.config -and $savedNow.config.agent_port) { [int]$savedNow.config.agent_port } else { 17800 }
    if ($savedNow -and $savedNow.terminal) {
      $lblLinked.Text = "Vinculada: $($savedNow.terminal.code)"
    }

    $ready = $false
    for ($i = 0; $i -lt 8; $i++) {
      Start-Sleep -Milliseconds 500
      if (Test-AgentAlive $port) { $ready = $true; break }
    }

    if ($ready) {
      Write-Log "LISTO: Agente encendido y respondiendo en http://127.0.0.1:$port"
      [System.Windows.Forms.MessageBox]::Show("Agente instalado y encendido correctamente en http://127.0.0.1:$port.", "Listo", "OK", "Information") | Out-Null
    } else {
      Write-Log "El agente se inicio; revisa $logFile si el POS sigue mostrando sin senal."
    }
  } finally {
    $btnInstall.Enabled = $true
    Refresh-NodeStatus
  }
})

$btnTestPrint.Add_Click({
  $dir = $txtDir.Text.Trim()
  if (-not (Test-Path (Join-Path $dir "pos-agent.js"))) { $dir = $SourceDir }
  $nodeExe = Get-NodeExe
  if (-not $nodeExe) { return }
  Write-Log "Enviando pagina de prueba a la ticketera..."
  Push-Location $dir
  try {
    $out = & $nodeExe "pos-agent.js" "probar" 2>&1
    foreach ($line in $out) { Write-Log "$line" }
  } finally {
    Pop-Location
  }
})

$btnUninstall.Add_Click({
  $confirm = [System.Windows.Forms.MessageBox]::Show("Se detendra el agente y se quitara el inicio automatico. Deseas continuar?", "Desinstalar agente", "YesNo", "Question")
  if ($confirm -ne "Yes") { return }
  Stop-RunningAgents
  & schtasks.exe /Delete /F /TN $TaskName 2>$null | Out-Null
  if (Test-Path $StartupVbs) { Remove-Item $StartupVbs -Force -ErrorAction SilentlyContinue }
  $dir = $txtDir.Text.Trim()
  if ($dir -and (Test-Path $dir) -and $dir -ne $SourceDir) {
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Log "Agente detenido y desinstalado."
  Refresh-NodeStatus
})

Refresh-NodeStatus
[void]$form.ShowDialog()
