# Reads recent mail from classic Outlook for Windows and prints it as JSON for Relay.
# READ-ONLY: it never sends, moves, deletes, flags or marks any message as read.
# Run by Relay with Windows PowerShell 5.1 (powershell.exe), which can talk to Outlook.
param([string]$Folder = 'Inbox', [int]$Days = 3, [int]$Max = 250)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Fail($code, $msg) { [Console]::Error.WriteLine("RELAY:$code`:$msg"); exit 2 }

# The new Outlook app (olk.exe) has no programming interface; only classic Outlook does.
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
  $box = $ns.GetDefaultFolder(6)   # 6 = Inbox
} catch { Fail 'START' ("Could not open Outlook: " + $_.Exception.Message) }

if ($Folder -and $Folder -ne 'Inbox') {
  try { $box = $box.Folders.Item($Folder) }          # a subfolder of the Inbox
  catch {
    try { $box = $box.Parent.Folders.Item($Folder) } # or a folder beside it
    catch { Fail 'FOLDER' "No mail folder named '$Folder' under or beside your Inbox." }
  }
}

$PR_SMTP = 'http://schemas.microsoft.com/mapi/proptag/0x39FE001F'
$cache = @{}
# SMTP address and job title for an address entry. Exchange lookups are slow, so cache them.
function Who($entry) {
  if (-not $entry) { return @{ email = $null; title = $null } }
  $key = [string]$entry.Address
  if ($cache.ContainsKey($key)) { return $cache[$key] }
  $email = $null; $title = $null
  if ($entry.Type -eq 'EX') {
    try { $email = $entry.PropertyAccessor.GetProperty($PR_SMTP) } catch {}
    try { $u = $entry.GetExchangeUser(); if ($u) { if (-not $email) { $email = $u.PrimarySmtpAddress }; $title = $u.JobTitle } } catch {}
  } else { $email = $entry.Address }
  $r = @{ email = $email; title = $title }
  $cache[$key] = $r
  return $r
}

# Outlook's Restrict wants the date in this PC's own short date/time format.
$since = (Get-Date).AddDays(-$Days).ToString('g')
$items = $box.Items
$items.Sort('[ReceivedTime]', $true)
$recent = $items.Restrict("[ReceivedTime] >= '$since'")

$out = New-Object System.Collections.ArrayList
foreach ($m in $recent) {
  if ($out.Count -ge $Max) { break }
  if ($m.Class -ne 43) { continue }   # 43 = mail item; skip meeting requests and receipts
  try {
    $to = New-Object System.Collections.ArrayList; $cc = New-Object System.Collections.ArrayList
    foreach ($r in $m.Recipients) {
      if ($r.Type -ne 1 -and $r.Type -ne 2) { continue }
      $w = Who $r.AddressEntry
      $a = [ordered]@{ name = $r.Name; email = $w.email }
      if ($r.Type -eq 1) { [void]$to.Add($a) } else { [void]$cc.Add($a) }
    }
    $s = Who $m.Sender
    $headers = ''
    try { $headers = [string]$m.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x007D001F') } catch {}
    $body = [string]$m.Body
    if ($body.Length -gt 8000) { $body = $body.Substring(0, 8000) }
    [void]$out.Add([ordered]@{
      id = $m.EntryID
      thread = $m.ConversationID
      from_name = $m.SenderName
      from_email = $s.email
      from_title = $s.title
      to = @($to); cc = @($cc)
      subject = $m.Subject
      received = $m.ReceivedTime.ToUniversalTime().ToString('o')
      bulk = ($headers -match '(?im)^(List-Unsubscribe|List-Id):') -or ($headers -match '(?im)^Precedence:\s*(bulk|list)')
      body = $body
    })
  } catch { continue }   # one unreadable item never stops the rest
}

$me = Who $ns.CurrentUser.AddressEntry
$meta = [ordered]@{ name = $ns.CurrentUser.Name; email = $me.email; title = $me.title }
[ordered]@{ me = $meta; folder = $box.Name; messages = $out } | ConvertTo-Json -Depth 5 -Compress
