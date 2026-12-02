# Triage Desk: the GitCode credential of this Windows machine for an agent
# launcher (Windows PowerShell 5.1). It follows the host's lookup
# (forges/gitcode/credential.js): GC_TOKEN, GITCODE_TOKEN and ATOMGIT_TOKEN
# in this process's environment, then the user's and the machine's
# ([Environment]::GetEnvironmentVariable(name, 'User' | 'Machine') reads the
# registry, so a setx made while DSH runs is found), then the gc login file
# (auth.json in GC_CONFIG_DIR or ~\.config\gc under the user profile, the
# token of the host's active user); a GC_HOST other than gitcode.com or
# atomgit.com takes its token from the login file only. The token is set as
# $env:GITCODE_TOKEN, which the agent inherits, and never printed; without
# a token the lookup accepts, $env:GITCODE_TOKEN and $env:GC_TOKEN are
# removed from this session (not from the user's or machine's environment).
# Before it, from credential.js: $tdGcNames (every variable), $tdGcTokens
# (the token variables, in order) and $tdGcPublic (the public hosts).
$tdGcLayers = @(foreach ($tdGcScope in 'Process', 'User', 'Machine') {
  $tdGcValues = @{}
  foreach ($tdGcName in $tdGcNames) { $tdGcValues[$tdGcName] = ([string][Environment]::GetEnvironmentVariable($tdGcName, $tdGcScope)).Trim() }
  [pscustomobject]@{ Where = @{ Process = 'environment'; User = 'user environment'; Machine = 'system environment' }[$tdGcScope]; Values = $tdGcValues }
})
# Every variable is named tdGc*, so the Remove-Variable at the end leaves no copy of a token in the session.
$tdGcFirst = { param($tdGcWanted) foreach ($tdGcLayer in $tdGcLayers) { if ($tdGcLayer.Values[$tdGcWanted]) { return $tdGcLayer.Values[$tdGcWanted] } }; '' }
$tdGcSource = 'none'
$tdGcToken = ''
$tdGcHost = & $tdGcFirst 'GC_HOST'
if ($tdGcHost -eq '') { $tdGcHost = $tdGcPublic[0] } else {
  # normalizeHost in credential.js: no host name, no credential; the port is read as a number, and port 443 is left out.
  $tdGcHost = $tdGcHost.ToLowerInvariant() -replace '^https?://', '' -replace '/+\z', '' -replace '^www\.', ''
  if ($tdGcHost -cnotmatch '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?\z') { $tdGcHost = '' }
  $tdGcHost = $tdGcHost -replace ':0+(?=\d)', ':' -replace ':443\z', ''
}
$tdGcIsPublic = $tdGcPublic -contains $tdGcHost
if ($tdGcIsPublic) {
  :tdGcLayers foreach ($tdGcLayer in $tdGcLayers) {
    foreach ($tdGcName in $tdGcTokens) {
      if ($tdGcLayer.Values[$tdGcName]) { $tdGcToken = $tdGcLayer.Values[$tdGcName]; $tdGcSource = $tdGcName + ' (' + $tdGcLayer.Where + ')'; break tdGcLayers }
    }
  }
}
if ($tdGcHost -ne '' -and $tdGcToken -eq '') {
  $tdGcDir = & $tdGcFirst 'GC_CONFIG_DIR'
  if ($tdGcDir -eq '') { $tdGcDir = Join-Path $env:USERPROFILE '.config\gc' }
  try {
    $tdGcAuth = Get-Content -Raw -LiteralPath (Join-Path $tdGcDir 'auth.json') -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json
    $tdGcEntry = $null
    if ($tdGcAuth.hosts) {
      $tdGcEntry = $tdGcAuth.hosts.PSObject.Properties[$tdGcHost]
      # loginFileToken in credential.js: a login saved for host:443 belongs to the host,
      if (-not $tdGcEntry) { $tdGcEntry = $tdGcAuth.hosts.PSObject.Properties[$tdGcHost + ':443'] }
      # and a public host without a login reads the other public host's.
      if (-not $tdGcEntry -and $tdGcIsPublic) {
        $tdGcOther = $tdGcPublic[1]
        if ($tdGcHost -eq $tdGcPublic[1]) { $tdGcOther = $tdGcPublic[0] }
        $tdGcEntry = $tdGcAuth.hosts.PSObject.Properties[$tdGcOther]
      }
    }
    if ($tdGcEntry -and $tdGcEntry.Value.active_user -is [string] -and $tdGcEntry.Value.users) {
      $tdGcUser = $tdGcEntry.Value.users.PSObject.Properties[$tdGcEntry.Value.active_user]
      if ($tdGcUser -and $tdGcUser.Value.token -is [string] -and $tdGcUser.Value.token.Trim() -ne '') {
        if ($tdGcIsPublic) { $tdGcToken = $tdGcUser.Value.token.Trim(); $tdGcSource = 'the gc login' }
        else { $tdGcSource = 'self-hosted' }
      }
    }
  } catch { }
}
if ($tdGcToken -ne '') {
  $env:GITCODE_TOKEN = $tdGcToken
  Write-Host ('Triage Desk: the agent gets the GitCode token from ' + $tdGcSource + ' as GITCODE_TOKEN.')
} else {
  # The prompts read GITCODE_TOKEN and GC_TOKEN, and here they hold no token
  # the lookup accepts (a self-hosted host's, or none), so this session and
  # the agent drop them. Env: is the process scope only: the user's and the
  # machine's environment are left alone.
  Remove-Item -Path Env:GITCODE_TOKEN, Env:GC_TOKEN -ErrorAction SilentlyContinue
  if ($tdGcSource -eq 'self-hosted') {
    Write-Host ('Triage Desk: GC_HOST names a self-hosted GitCode (' + $tdGcHost + '); its token is not given to the agent, whose commands call api.gitcode.com.')
  } else {
    Write-Host 'Triage Desk: no GitCode token found on this computer (GC_TOKEN, GITCODE_TOKEN, ATOMGIT_TOKEN or a gc login), so the agent cannot call the GitCode API. Set one, then launch again.'
  }
}
Remove-Variable -Name tdGc* -ErrorAction SilentlyContinue
