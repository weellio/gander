# Gander: which programs are using the GPU, from Windows' own counters.
#
# nvidia-smi cannot say this on Windows (the WDDM driver model reports
# per-process video memory as [N/A]). Windows itself tracks it per process:
# these are the counters Task Manager's GPU columns read. They come from the
# Windows graphics kernel, not from NVIDIA's driver library, so reading them
# does not interrupt the driver the way nvidia-smi does.
#
# Prints one JSON array: [{ pid, name, gpuPct, vramMB, engines, cmd, claudePid }]
# claudePid = the nearest claude.exe ancestor, when a Claude Code session started it.
$ErrorActionPreference = 'SilentlyContinue'
$rows = @{}
# Utilisation is a rate, so it needs two samples a second apart; both counters
# are read in ONE pass (each pass enumerates ~470 engine instances, measured at
# about a second apiece). The last sample has both.
$s = Get-Counter -Counter '\GPU Engine(*)\Utilization Percentage', '\GPU Process Memory(*)\Dedicated Usage' -SampleInterval 1 -MaxSamples 2
function Row($id) { if (-not $rows.ContainsKey($id)) { $rows[$id] = @{ pid = $id; gpuPct = 0.0; vramMB = 0.0; engines = @{} } }; return $rows[$id] }
if ($s) {
  foreach ($c in $s[-1].CounterSamples) {
    if ($c.Path -match 'utilization percentage') {
      if ($c.InstanceName -notmatch 'pid_(\d+)_.*engtype_(\w+)') { continue }
      $r = Row ([int]$Matches[1]); $eng = $Matches[2]
      $r.gpuPct += $c.CookedValue
      if ($c.CookedValue -gt 0.5) { $r.engines[$eng] = 1 }
    } elseif ($c.InstanceName -match 'pid_(\d+)') {
      $r = Row ([int]$Matches[1]); $r.vramMB += $c.CookedValue / 1MB
    }
  }
}
$keep = $rows.Values | Where-Object { $_.gpuPct -ge 1 -or $_.vramMB -ge 64 }
$procs = @{}; Get-CimInstance Win32_Process | ForEach-Object { $procs[[int]$_.ProcessId] = $_ }
$out = foreach ($r in $keep) {
  $p = $procs[[int]$r.pid]
  if (-not $p) { continue }
  # nearest claude.exe ancestor (a session started this)
  $claude = $null; $cur = $p
  for ($i = 0; $i -lt 12 -and $cur; $i++) {
    $par = $procs[[int]$cur.ParentProcessId]
    if (-not $par -or $par.ProcessId -eq $cur.ProcessId) { break }
    if ($par.Name -eq 'claude.exe') { $claude = [int]$par.ProcessId; break }
    $cur = $par
  }
  $cmd = [string]$p.CommandLine
  if ($cmd.Length -gt 300) { $cmd = $cmd.Substring(0, 300) }
  [pscustomobject]@{
    pid = [int]$r.pid; name = ($p.Name -replace '\.exe$', ''); gpuPct = [math]::Round([math]::Min(100, $r.gpuPct), 1)
    vramMB = [math]::Round($r.vramMB); engines = @($r.engines.Keys); cmd = $cmd; claudePid = $claude
  }
}
ConvertTo-Json -Compress -Depth 3 -InputObject @($out | Sort-Object vramMB -Descending)
