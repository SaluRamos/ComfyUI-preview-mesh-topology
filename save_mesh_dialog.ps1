param([string]$FileName, [string]$Extension)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$dialog = New-Object System.Windows.Forms.SaveFileDialog
try {
    $dialog.Title = 'Exportar malha 3D'
    $dialog.FileName = $FileName
    $dialog.Filter = "$($Extension.ToUpper()) (*.$Extension)|*.$Extension"
    $dialog.DefaultExt = $Extension
    $dialog.AddExtension = $true
    $dialog.OverwritePrompt = $true
    if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
        ConvertTo-Json -InputObject $dialog.FileName -Compress
    } else {
        'null'
    }
} finally {
    $dialog.Dispose()
    $owner.Dispose()
}
