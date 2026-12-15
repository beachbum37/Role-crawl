# Reads meetings from classic Outlook's calendar (the last -Days, and the next -Ahead for meeting
# prep) and prints them as JSON for Relay.
# READ-ONLY: it never creates, changes, accepts, declines or deletes any calendar item.
# Run by Relay with Windows PowerShell 5.1 (powershell.exe), which can talk to Outlook.
param([int]$Days = 2, [int]$Ahead = 0, [int]$Max = 200)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Fail($code, $msg) { [Console]::Error.WriteLine("RELAY:$code`:$msg"); exit 2 }

$classic = $null
try { $classic = Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\Outlook.Application\CLSID' -ErrorAction Stop } catch {}
if (-not $classic) {
  if (Get-Process -Name olk -ErrorAction SilentlyContinue) { Fail 'NEW_OUTLOOK' 'You are using the new Outlook app, which programs cannot read.' }
  Fail 'NO_OUTLOOK' 'Classic Outlook is not installed on this PC.'
}

try {
  try { $ol = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') }
  catch { $ol = New-Object -ComObject Outlook.Application }
  $ns = $ol.GetNamespace('MAPI')
  $cal = $ns.GetDefaultFolder(9)   # 9 = Calendar
} catch { Fail 'START' ("Could not open Outlook: " + $_.Exception.Message) }

$PR_SMTP = 'http://schemas.microsoft.com/mapi/proptag/0x39FE001F'
$cache = @{}
function Email($entry) {
  if (-not $entry) { return $null }
  $key = [string]$entry.Address
  if ($cache.ContainsKey($key)) { return $cache[$key] }
  $email = $null
  if ($entry.Type -eq 'EX') {
    try { $email = $entry.PropertyAccessor.GetProperty($PR_SMTP) } catch {}
    if (-not $email) { try { $u = $entry.GetExchangeUser(); if ($u) { $email = $u.PrimarySmtpAddress } } catch {} }
  } else { $email = $entry.Address }
  $cache[$key] = $email
  return $email
}

# Meetings that start in the window: the last -Days (for summaries) and the next -Ahead (for
# prep). Relay sorts out which have ended. Recurring meetings need
# IncludeRecurrences, which only works on a list sorted by Start before Restrict.
$now = Get-Date
$since = $now.AddDays(-$Days).ToString('g')
$until = $now.AddDays($Ahead).ToString('g')
$items = $cal.Items
$items.Sort('[Start]')
$items.IncludeRecurrences = $true
$found = $items.Restrict("[Start] >= '$since' AND [Start] <= '$until'")

$out = New-Object System.Collections.ArrayList
foreach ($a in $found) {
  if ($out.Count -ge $Max) { break }
  if ($a.Class -ne 26) { continue }   # 26 = appointment
  try {
    $people = New-Object System.Collections.ArrayList
    foreach ($r in $a.Recipients) {
      if ($r.Type -eq 3) { continue }   # 3 = a room or resource
      # A distribution list (Exchange 1, Outlook contact group 11) stands for several people.
      $grp = $false; try { $grp = @(1, 11) -contains [int]$r.AddressEntry.AddressEntryUserType } catch {}
      [void]$people.Add([ordered]@{ name = $r.Name; email = (Email $r.AddressEntry); optional = ($r.Type -eq 2); group = $grp })
    }
    $org = $null; $orgEmail = $null
    try { $oe = $a.GetOrganizer(); if ($oe) { $org = $oe.Name; $orgEmail = Email $oe } } catch { $org = $a.Organizer }
    $body = [string]$a.Body
    if ($body.Length -gt 2000) { $body = $body.Substring(0, 2000) }
    [void]$out.Add([ordered]@{
      id = ([string]$a.GlobalAppointmentID) + '@' + $a.Start.ToUniversalTime().ToString('o')
      subject = $a.Subject
      start = $a.Start.ToUniversalTime().ToString('o')
      end = $a.End.ToUniversalTime().ToString('o')
      all_day = [bool]$a.AllDayEvent
      canceled = ($a.MeetingStatus -eq 5 -or $a.MeetingStatus -eq 7)
      declined = ($a.ResponseStatus -eq 4)
      organizer = $org
      organizer_email = $orgEmail
      attendees = @($people)
      location = $a.Location
      body = $body
    })
  } catch { continue }   # one unreadable item never stops the rest
}

$me = Email $ns.CurrentUser.AddressEntry
[ordered]@{ me = [ordered]@{ name = $ns.CurrentUser.Name; email = $me }; meetings = $out } | ConvertTo-Json -Depth 5 -Compress
