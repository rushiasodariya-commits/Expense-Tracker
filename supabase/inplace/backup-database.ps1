# Writes a read-only logical backup of the known personal project. Use an encrypted local directory.
param(
  [Parameter(Mandatory = $true)] [string]$BackupDirectory,
  [Parameter(Mandatory = $true)] [string]$RootCertificate,
  [string]$SessionPooler = ''
)
$ErrorActionPreference = 'Stop'
$project = 'vwstkkuydxioacskwwdk'
$dump = (Get-Command pg_dump -CommandType Application -ErrorAction Stop).Source
$restore = (Get-Command pg_restore -CommandType Application -ErrorAction Stop).Source
$directory = (Resolve-Path -LiteralPath $BackupDirectory).Path
if (!(Test-Path -LiteralPath $directory -PathType Container)) { throw 'Choose an existing encrypted local backup directory.' }
$certificate = (Resolve-Path -LiteralPath $RootCertificate).Path.Replace('\','\\').Replace("'","\'")

$databaseHost = "db.$project.supabase.co"
$databaseUser = 'postgres'
if ($SessionPooler) {
  if ($SessionPooler -notmatch '^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$') { throw 'Use the Session pooler hostname shown in the verified Supabase project.' }
  $databaseHost = $SessionPooler
  $databaseUser = "postgres.$project"
}
$label = Get-Date -Format 'yyyyMMdd-HHmmss'
$archive = Join-Path $directory "expense-tracker-$label.dump"
$checksum = "$archive.sha256"
if ((Test-Path -LiteralPath $archive) -or (Test-Path -LiteralPath $checksum)) { throw 'Copy the previous backup to safety before retrying.' }

# The password is entered at pg_dump's hidden prompt. Keep it outside command text and chat.
# A libpq connection string pins the expected host, port, database and TLS mode.
$connection = "host=$databaseHost port=5432 user=$databaseUser dbname=postgres sslmode=verify-full sslrootcert='$certificate'"
& $dump '--dbname' $connection '--password' '--format=custom' '--schema=public' '--schema=expense_private' '--schema=auth' '--schema=storage' '--file' $archive
if ($LASTEXITCODE -ne 0) { throw 'Database backup failed. Treat any partial archive as unusable.' }
$contents = & $restore '--list' $archive
if ($LASTEXITCODE -ne 0) { throw 'Could not read the backup archive.' }
$tableData = @('public accounts', 'public categories', 'public user_settings', 'public transactions', 'public receipts',
  'expense_private owner_account', 'expense_private applied_change', 'auth users', 'auth identities', 'storage buckets', 'storage objects')
foreach ($entry in $tableData) {
  if (!($contents -match ('\bTABLE DATA\s+' + [regex]::Escape($entry) + '\s'))) { throw "Backup is missing $entry." }
}
# Read the archive and decompress its data while sending SQL to the Windows null device.
& $restore '--file=NUL' $archive
if ($LASTEXITCODE -ne 0) { throw 'The backup did not pass data decompression.' }
$digest = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
Set-Content -LiteralPath $checksum -Value "$digest  $([System.IO.Path]::GetFileName($archive))" -Encoding ascii
Write-Output "Verified archive readability, required table entries and SHA-256. Isolated restore and receipt object backup are separate checks."
