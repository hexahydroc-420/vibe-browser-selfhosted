[CmdletBinding()]
param(
    [string]$ProcessName = 'msedge',
    [string]$PathPattern = '*\Microsoft\Edge Beta\Application\msedge.exe',
    [switch]$Quiet
)

$ErrorActionPreference = 'SilentlyContinue'

# Lower the dedicated background AI browser processes to BelowNormal (Priority 6)
# while preserving Idle (4) renderers, so your primary browser's audio service
# and Windows audiodg.exe (Priority 8) are never preempted during background research.
$adjusted = 0
$alreadyOk = 0
$failed = 0

$procs = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -like $PathPattern } catch { $false }
}

foreach ($p in $procs) {
    try {
        $cls = $p.PriorityClass
        if ($cls -eq [System.Diagnostics.ProcessPriorityClass]::Idle -or
            $cls -eq [System.Diagnostics.ProcessPriorityClass]::BelowNormal) {
            $alreadyOk++
            continue
        }
        $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
        $adjusted++
    } catch {
        $failed++
    }
}

if (-not $Quiet) {
    [PSCustomObject]@{
        timestamp = (Get-Date).ToString('o')
        matched_procs = @($procs).Count
        adjusted_to_below_normal = $adjusted
        already_low = $alreadyOk
        failed = $failed
    } | ConvertTo-Json -Compress
}
