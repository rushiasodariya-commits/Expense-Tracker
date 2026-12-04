param([switch]$ReadinessConfirmed)

$ErrorActionPreference = 'Stop'
if (!$ReadinessConfirmed) {
  throw 'Run readiness.sql on the intended Supabase project and verify all six results are true before building.'
}

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$baseConfig = Join-Path $root '.phase5d-local\.env'
$override = Join-Path $root '.phase5d-local\.env.inplace.local'
$release = Join-Path $root 'Expense-Tracker-Netlify-import-enabled.zip'
if (!(Test-Path -LiteralPath $baseConfig -PathType Leaf)) {
  throw 'Copy your existing local .phase5d-local\.env browser configuration into the source folder first.'
}
if ((Test-Path -LiteralPath $override) -or (Test-Path -LiteralPath $release)) {
  throw 'Move the existing override or ZIP aside before building a new release.'
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Push-Location -LiteralPath $root
try {
  if (!(Test-Path -LiteralPath 'node_modules\.bin\vite.cmd')) {
    npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
  }
  Set-Content -LiteralPath $override -Value 'VITE_STATEMENT_IMPORT_ENABLED=true' -Encoding ascii
  try {
    npm.cmd run inplace:build
    if ($LASTEXITCODE -ne 0) { throw 'Build or production verification failed. Keep the current Netlify release.' }
    $buildDirectory = Join-Path $root '.inplace-app'
    $temporaryZip = "$release.tmp"
    try {
      $archive = [IO.Compression.ZipFile]::Open($temporaryZip, [IO.Compression.ZipArchiveMode]::Create)
      try {
        $files = @(Get-ChildItem -LiteralPath $buildDirectory -File -Recurse)
        foreach ($file in $files) {
          $entry = $file.FullName.Substring($buildDirectory.Length + 1).Replace('\', '/')
          [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $archive, $file.FullName, $entry, [IO.Compression.CompressionLevel]::Optimal)
        }
      } finally { $archive.Dispose() }
      $archive = [IO.Compression.ZipFile]::OpenRead($temporaryZip)
      try {
        if ($archive.Entries.Count -ne $files.Count -or !$archive.GetEntry('index.html') -or
            !$archive.GetEntry('_headers') -or !$archive.GetEntry('sw.js')) {
          throw 'The ZIP does not match the release file list.'
        }
        foreach ($entry in $archive.Entries) {
          if ($entry.FullName -notmatch '^(?:assets/)?[a-zA-Z0-9_.-]+$') {
            throw 'The ZIP contains an invalid Netlify entry path.'
          }
          $stream = $entry.Open()
          try {
            $target = Join-Path $buildDirectory $entry.FullName
            if ((Get-FileHash -Algorithm SHA256 -InputStream $stream).Hash -ne
                (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash) {
              throw "ZIP content mismatch: $($entry.FullName)"
            }
          } finally { $stream.Dispose() }
        }
      } finally { $archive.Dispose() }
      Move-Item -LiteralPath $temporaryZip -Destination $release
    } finally {
      if (Test-Path -LiteralPath $temporaryZip) { Remove-Item -LiteralPath $temporaryZip }
    }
    $digest = (Get-FileHash -LiteralPath $release -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$release.sha256" -Value "$digest  $([IO.Path]::GetFileName($release))" -Encoding ascii
    Write-Output "Verified package: $release"
  } finally {
    Remove-Item -LiteralPath $override
  }
} finally {
  Pop-Location
}
