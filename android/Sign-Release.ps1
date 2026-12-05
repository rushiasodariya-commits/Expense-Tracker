param(
    [Parameter(Mandatory = $true)]
    [string]$UnsignedApk,
    [Parameter(Mandatory = $true)]
    [string]$OutputApk,
    [switch]$InitializeSigningIdentity
)

$ErrorActionPreference = 'Stop'
$unsignedPath = (Resolve-Path -LiteralPath $UnsignedApk).Path
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputApk)
$signer = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0\apksigner.bat'
$identityPath = Join-Path $env:LOCALAPPDATA 'ExpenseTrackerSigning'
$store = Join-Path $identityPath 'release.p12'
$passwordFile = Join-Path $identityPath 'release-password.dpapi'
$keyAlias = 'expense-tracker-release'

if (!(Test-Path -LiteralPath $signer)) { throw 'Set ANDROID_HOME to an SDK with build-tools 36.0.0.' }
if ($unsignedPath -eq $outputPath -or (Test-Path -LiteralPath $outputPath)) {
    throw 'Choose a new output filename for the signed APK.'
}

try {
    if (!(Test-Path -LiteralPath $store) -and !(Test-Path -LiteralPath $passwordFile) -and $InitializeSigningIdentity) {
        New-Item -ItemType Directory -Path $identityPath -Force | Out-Null
        $password = New-Object byte[] 32
        $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($password) } finally { $random.Dispose() }
        $env:EXPENSE_ANDROID_SIGNING_PASSWORD = [Convert]::ToBase64String($password)
        [Array]::Clear($password, 0, $password.Length)
        ConvertTo-SecureString $env:EXPENSE_ANDROID_SIGNING_PASSWORD -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content -LiteralPath $passwordFile -Encoding ascii
        try {
            $keyOptions = @('-genkeypair', '-storetype', 'PKCS12', '-keystore', $store, '-alias', $keyAlias,
                '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Expense Tracker Android Release',
                '-storepass:env', 'EXPENSE_ANDROID_SIGNING_PASSWORD', '-keypass:env', 'EXPENSE_ANDROID_SIGNING_PASSWORD', '-noprompt')
            & keytool.exe @keyOptions
            if ($LASTEXITCODE -ne 0) { throw 'Android release key generation failed.' }
        } catch {
            if (!(Test-Path -LiteralPath $store)) { Remove-Item -LiteralPath $passwordFile }
            throw
        }
    } else {
        if (!(Test-Path -LiteralPath $store) -or !(Test-Path -LiteralPath $passwordFile)) {
            throw 'The original signing identity is missing. Restore it before signing an update.'
        }
        $secured = (Get-Content -LiteralPath $passwordFile -Raw).Trim() | ConvertTo-SecureString
        $loaded = New-Object System.Net.NetworkCredential('', $secured)
        $env:EXPENSE_ANDROID_SIGNING_PASSWORD = $loaded.Password
    }
    $signOptions = @('sign', '--ks', $store, '--ks-type', 'PKCS12', '--ks-key-alias', $keyAlias,
        '--ks-pass', 'env:EXPENSE_ANDROID_SIGNING_PASSWORD', '--key-pass', 'env:EXPENSE_ANDROID_SIGNING_PASSWORD',
        '--v4-signing-enabled', 'false', '--out', $outputPath, $unsignedPath)
    & $signer @signOptions
    if ($LASTEXITCODE -ne 0) { throw 'APK signing failed.' }
    & $signer verify --verbose --print-certs $outputPath
    if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed.' }
    $digest = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash.ToLowerInvariant()
    "$digest  $([IO.Path]::GetFileName($outputPath))" | Set-Content -LiteralPath ($outputPath + '.sha256') -Encoding ascii
} finally {
    Remove-Item Env:EXPENSE_ANDROID_SIGNING_PASSWORD -ErrorAction SilentlyContinue
}
