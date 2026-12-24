# Fresh Windows release runner only. No certificate material in repo/artifacts.
param([Parameter(Mandatory = $true)][ValidateSet('signed', 'unsigned')][string]$SigningMode)
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:RUNNER_TEMP ("todo-win-sign-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$imported = @()
try {
    $thumbprint = $null
    if ($SigningMode -eq 'signed') {
        $pfx = Join-Path $work 'certificate.pfx'
        [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE))
        $password = ConvertTo-SecureString $env:WINDOWS_CERTIFICATE_PASSWORD -AsPlainText -Force
        $imported = @(Import-PfxCertificate -FilePath $pfx -CertStoreLocation Cert:\CurrentUser\My -Password $password)
        Remove-Item -LiteralPath $pfx -Force
        Remove-Item Env:WINDOWS_CERTIFICATE,Env:WINDOWS_CERTIFICATE_PASSWORD
        $cert = @($imported | Where-Object { $_.HasPrivateKey -and $_.EnhancedKeyUsageList.ObjectId -contains '1.3.6.1.5.5.7.3.3' })
        if ($cert.Count -ne 1) { throw 'Expected exactly one code signing certificate with private key' }
        $thumbprint = $cert[0].Thumbprint
        $config = Join-Path $work 'signing.json'
        @{ bundle = @{ windows = @{ certificateThumbprint = $thumbprint; digestAlgorithm = 'sha256'; timestampUrl = $env:WINDOWS_TIMESTAMP_URL; tsp = $true } } } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $config -Encoding utf8
    }
    $updaterConfig=Join-Path $work 'updater.json'
    node scripts/update-release-config.mjs $updaterConfig
    if ($LASTEXITCODE -ne 0) { throw 'Updater trust configuration invalid' }
    if ($SigningMode -eq 'signed') {
        node scripts/build-windows.mjs release $config $updaterConfig
    } else {
        # No Authenticode override; the updater config and signing key are
        # still mandatory. --no-sign would suppress updater signing too.
        node scripts/build-windows.mjs release-unsigned $updaterConfig
    }
    if ($LASTEXITCODE -ne 0) { throw 'Windows release build failed' }
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY,Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    $bundle = 'src-tauri/target/x86_64-pc-windows-msvc/release/bundle'
    $nsis = @(Get-ChildItem (Join-Path $bundle 'nsis') -File -Filter '*.exe')
    $msi = @(Get-ChildItem (Join-Path $bundle 'msi') -File -Filter '*.msi')
    if ($nsis.Count -ne 1 -or $msi.Count -ne 1) { throw 'Expected exactly one NSIS and one MSI installer' }
    function Assert-ReleaseSignature([string]$Path) {
        $signature = Get-AuthenticodeSignature -LiteralPath $Path
        if ($SigningMode -eq 'unsigned') {
            if ($signature.Status -ne 'NotSigned') { throw 'Expected an unsigned Windows installer or application' }
            return
        }
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $thumbprint -or !$signature.TimeStamperCertificate) {
            throw "Missing, untrusted or untimestamped Authenticode signature on installer or application"
        }
    }
    Assert-ReleaseSignature $nsis[0].FullName
    Assert-ReleaseSignature $msi[0].FullName
    # The bundler restores its original build binary after each package type.
    # Verify the *actual embedded app*, not an unsigned build-tree placeholder.
    $nsisDir = Join-Path $work 'nsis-extraction'
    $msiDir = Join-Path $work 'msi-extraction'
    New-Item -ItemType Directory -Path $nsisDir,$msiDir | Out-Null
    $command = Get-Command 7z.exe -ErrorAction SilentlyContinue
    $sevenZip = if ($command) { $command.Source } else { Join-Path $env:ProgramFiles '7-Zip/7z.exe' }
    if (!(Test-Path -LiteralPath $sevenZip)) { throw '7-Zip missing; cannot verify embedded NSIS application' }
    & $sevenZip x -y "-o$nsisDir" $nsis[0].FullName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'NSIS extraction failed' }
    # /a is an administrative extraction to a temporary directory, not an
    # installation of the app into the runner's normal programs directory.
    $arguments = "/a `"$($msi[0].FullName)`" /qn /norestart TARGETDIR=`"$msiDir`""
    $result = Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru
    if ($result.ExitCode -ne 0) { throw "MSI administrative extraction failed ($($result.ExitCode))" }
    $pkg = Get-Content package.json -Raw | ConvertFrom-Json
    $tauri = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
    $binaryNames = @("$($pkg.name).exe", "$($tauri.productName).exe")
    if ($tauri.mainBinaryName) { $binaryNames += "$($tauri.mainBinaryName).exe" }
    foreach ($directory in @($nsisDir,$msiDir)) {
        $embedded = @(Get-ChildItem -LiteralPath $directory -Recurse -File | Where-Object { $_.Name -in $binaryNames })
        if ($embedded.Count -ne 1) { throw 'Cannot uniquely identify embedded application executable' }
        Assert-ReleaseSignature $embedded[0].FullName
    }
} finally {
    foreach ($cert in $imported) {
        Remove-Item -LiteralPath ("Cert:\CurrentUser\My\" + $cert.Thumbprint) -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
