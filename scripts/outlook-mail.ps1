# Reads recent mail from classic Outlook for Windows and prints it as JSON for Relay.
# READ-ONLY: it never sends, moves, deletes, flags or marks any message as read.
param([string]$Folder = 'Inbox', [int]$Days = 3, [int]$Max = 300)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

try { $ol = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') }
catch { $ol = New-Object -ComObject Outlook.Application }
$ns = $ol.GetNamespace('MAPI')
$box = $ns.GetDefaultFolder(6)   # 6 = Inbox
if ($Folder -and $Folder -ne 'Inbox') { $box = $box.Parent.Folders.Item($Folder) }

function Smtp($entry) {
  if (-not $entry) { return $null }
  try {
    if ($entry.Type -eq 'EX') { $u = $entry.GetExchangeUser(); if ($u) { return $u.PrimarySmtpAddress } }
  } catch {}
  return $entry.Address
}
function Title($entry) {
  try { if ($entry.Type -eq 'EX') { $u = $entry.GetExchangeUser(); if ($u) { return $u.JobTitle } } } catch {}
  return $null
}

$since = (Get-Date).AddDays(-$Days).ToString('MM/dd/yyyy hh:mm tt')
$items = $box.Items
$items.Sort('[ReceivedTime]', $true)
$recent = $items.Restrict("[ReceivedTime] >= '$since'")

$out = New-Object System.Collections.ArrayList
$n = 0
foreach ($m in $recent) {
  if ($n -ge $Max) { break }
  if ($m.Class -ne 43) { continue }   # 43 = mail item (skip meeting requests, reports)
  $n++
  $to = @(); $cc = @()
  foreach ($r in $m.Recipients) {
    $a = [ordered]@{ name = $r.Name; email = (Smtp $r.AddressEntry) }
    if ($r.Type -eq 1) { $to += $a } elseif ($r.Type -eq 2) { $cc += $a }
  }
  $unsub = $null
  try { $unsub = $m.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/string/{00020386-0000-0000-C000-000000000046}/List-Unsubscribe') } catch {}
  $body = [string]$m.Body
  if ($body.Length -gt 8000) { $body = $body.Substring(0, 8000) }
  [void]$out.Add([ordered]@{
    id = $m.EntryID
    thread = $m.ConversationID
    from_name = $m.SenderName
    from_email = (Smtp $m.Sender)
    from_title = (Title $m.Sender)
    to = $to; cc = $cc
    subject = $m.Subject
    received = $m.ReceivedTime.ToUniversalTime().ToString('o')
    bulk = [bool]$unsub
    body = $body
  })
}

$me = $ns.CurrentUser
$meta = [ordered]@{ name = $me.Name; email = (Smtp $me.AddressEntry); title = (Title $me.AddressEntry) }
[ordered]@{ me = $meta; messages = $out } | ConvertTo-Json -Depth 5 -Compress
