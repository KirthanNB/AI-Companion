// src/services/DesktopUIAService.js
// Freefall-grade unified Windows UI Automation (UIA) engine for Chrome & native desktop apps:
//   1. Persistent PowerShell worker (BelowNormal priority, JSON-lines over stdin/stdout).
//   2. Single-call CacheRequest (11 pre-cached properties, zero per-node COM thrashing).
//   3. Rich metadata: AutomationId, HelpText, HasKeyboardFocus, IsModal/IsDialog, SplitButton, DataItem.
//   4. Out-of-process UIA patterns + Win32 PostMessage no-mouse click fallback.
//   5. Freefall 25ms polling readback (up to 1000ms) with MAX_READBACK_CHARS = 65_536.
//   6. Target binding (PID + HWND + createdAt), refuses ApplicationFrameHost & WindowsTerminal, IsPassword guard.

const { spawn } = require('child_process');

const REFUSED_PROCESS_NAMES = new Set(['ApplicationFrameHost', 'WindowsTerminal']);
const MAX_READBACK_CHARS = 65536;
const READBACK_WAIT_MS = 1000;
const READBACK_STEP_MS = 25;

function isRefusedProcess(procName) {
    return REFUSED_PROCESS_NAMES.has(String(procName || '').trim());
}

function validateRef(ref) {
    if (typeof ref !== 'string') {
        return { ok: false, error: `Invalid ref type (${typeof ref}). Pass a string ref ID like "w6".` };
    }
    const clean = ref.trim();
    if (!clean || clean === '[object Object]' || !/^w\d+$/i.test(clean)) {
        return { ok: false, error: `Invalid ref "${clean}". Run desktop_ui snapshot first and pass a valid ID like "w6".` };
    }
    return { ok: true, ref: clean.toLowerCase() };
}

function formatUIAElements(elements = []) {
    return elements
        .map((el) => {
            const name = el.name ? ` "${String(el.name).replace(/\s+/g, ' ').trim().slice(0, 80)}"` : '';
            const aid = el.automationId ? ` [id: ${String(el.automationId).slice(0, 32)}]` : '';
            const help = !el.name && el.helpText ? ` [help: "${String(el.helpText).slice(0, 40)}"]` : '';
            const val = el.isPassword
                ? ' [password]'
                : el.value
                    ? ` [value: "${String(el.value).slice(0, 40)}"]`
                    : '';
            const focus = el.hasFocus ? ' [focused]' : '';
            const modal = el.isModal ? ' [modal]' : '';
            const state = el.enabled === false ? ' [disabled]' : '';
            return `- ${el.role || 'control'}${name}${aid}${help}${val}${focus}${modal}${state} [ref: ${el.ref}]`;
        })
        .join('\n');
}

function buildSnapshotScript(windowTitle = '', maxItems = 120) {
    const safeTitle = String(windowTitle || '').replace(/'/g, "''");
    return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ErrorActionPreference = 'SilentlyContinue'

$root = [System.Windows.Automation.AutomationElement]::RootElement
$target = $null

if ('${safeTitle}' -ne '') {
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $wins) {
    $procName = ''
    try { $procName = (Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName } catch {}
    if ($procName -eq 'ApplicationFrameHost' -or $procName -eq 'WindowsTerminal') { continue }
    if ($w.Current.Name -and $w.Current.Name.ToLower().Contains('${safeTitle}'.ToLower())) {
      $target = $w
      break
    }
  }
}

if (-not $target) {
  $target = [System.Windows.Automation.AutomationElement]::FocusedElement
  while ($target -and $target.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) {
    $parent = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($target)
    if (-not $parent -or $parent -eq $root) { break }
    $target = $parent
  }
}

if (-not $target) {
  @{ windowTitle = ''; pid = 0; hwnd = 0; createdAt = ''; elements = @() } | ConvertTo-Json -Depth 3 -Compress
  exit 0
}

$targetPid = [int]$target.Current.ProcessId
$targetHwnd = [int64]$target.Current.NativeWindowHandle
$createdAt = ''
$procName = ''
try {
  $p = Get-Process -Id $targetPid -ErrorAction Stop
  $procName = [string]$p.ProcessName
  $createdAt = $p.StartTime.ToUniversalTime().ToString('o')
} catch {}

if ($procName -eq 'ApplicationFrameHost' -or $procName -eq 'WindowsTerminal') {
  @{ windowTitle = [string]$target.Current.Name; pid = $targetPid; hwnd = $targetHwnd; createdAt = $createdAt; refused = $procName; elements = @() } | ConvertTo-Json -Depth 3 -Compress
  exit 0
}

# Build ONE CacheRequest (Freefall pattern: avoids ~700 cross-process COM property calls)
$cacheReq = New-Object System.Windows.Automation.CacheRequest
$cacheReq.TreeScope = [System.Windows.Automation.TreeScope]::Subtree
$cacheReq.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::Full
$cacheReq.Add([System.Windows.Automation.AutomationElement]::BoundingRectangleProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::ProcessIdProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::ControlTypeProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::NameProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::HasKeyboardFocusProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::IsEnabledProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::AutomationIdProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::HelpTextProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::IsPasswordProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::NativeWindowHandleProperty) | Out-Null
$cacheReq.Add([System.Windows.Automation.AutomationElement]::IsOffscreenProperty) | Out-Null

$isModal = $false
try {
  $wp = $null
  if ($target.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) {
    $isModal = [bool]$wp.Current.IsModal
  }
} catch {}

function Collect-CachedNodes($scopeEl, $types, $limit) {
  $conds = $types | ForEach-Object {
    New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_)
  }
  $orCond = New-Object System.Windows.Automation.OrCondition($conds)
  $scope = $cacheReq.Activate()
  try {
    $found = $scopeEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
  } finally {
    $scope.Dispose()
  }

  $out = @()
  $i = 1
  foreach ($n in $found) {
    if ($i -gt $limit) { break }
    $c = $n.Cached
    if ($c.IsOffscreen) { continue }
    $rect = $c.BoundingRectangle
    if ($rect.Width -le 0 -or $rect.Height -le 0) { continue }

    $role = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    $name = [string]$c.Name
    $aid = [string]$c.AutomationId
    $help = [string]$c.HelpText
    $isPw = [bool]$c.IsPassword
    $val = ''
    # Value is deliberately NOT cached (Freefall privacy rule: read only for plain non-password fields)
    if (-not $isPw -and ($role -eq 'Edit' -or $role -eq 'ComboBox')) {
      try {
        $vp = $null
        if ($n.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
          $rawVal = [string]$vp.Current.Value
          if ($rawVal.Length -le ${MAX_READBACK_CHARS}) { $val = $rawVal }
        }
      } catch {}
    }

    if (-not $name -and -not $val -and -not $aid -and -not $help -and -not $isPw) { continue }

    $out += [pscustomobject]@{
      ref = "w$i"
      role = $role.ToLower()
      name = $name
      automationId = $aid
      helpText = $help
      value = $val
      isPassword = $isPw
      hasFocus = [bool]$c.HasKeyboardFocus
      isModal = $isModal
      enabled = [bool]$c.IsEnabled
      x = [int]($rect.X + ($rect.Width / 2))
      y = [int]($rect.Y + ($rect.Height / 2))
      left = [int]$rect.X
      top = [int]$rect.Y
    }
    $i++
  }
  return $out
}

$interactiveTypes = @(
  [System.Windows.Automation.ControlType]::Button,
  [System.Windows.Automation.ControlType]::SplitButton,
  [System.Windows.Automation.ControlType]::Edit,
  [System.Windows.Automation.ControlType]::Document,
  [System.Windows.Automation.ControlType]::Hyperlink,
  [System.Windows.Automation.ControlType]::ListItem,
  [System.Windows.Automation.ControlType]::DataItem,
  [System.Windows.Automation.ControlType]::MenuItem,
  [System.Windows.Automation.ControlType]::TabItem,
  [System.Windows.Automation.ControlType]::CheckBox,
  [System.Windows.Automation.ControlType]::RadioButton,
  [System.Windows.Automation.ControlType]::ComboBox,
  [System.Windows.Automation.ControlType]::TreeItem
)

$items = Collect-CachedNodes $target $interactiveTypes ${maxItems}

if ($items.Count -lt 4) {
  $docCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Document
  )
  $docs = $target.FindAll([System.Windows.Automation.TreeScope]::Descendants, $docCond)
  $deepTypes = $interactiveTypes + @([System.Windows.Automation.ControlType]::Text)
  foreach ($d in $docs) {
    $deep = Collect-CachedNodes $d $deepTypes ${maxItems}
    if ($deep.Count -gt $items.Count) {
      $items = $deep
      break
    }
  }
}

@{
  windowTitle = [string]$target.Current.Name
  processName = $procName
  pid = $targetPid
  hwnd = $targetHwnd
  createdAt = $createdAt
  isModal = $isModal
  elements = $items
} | ConvertTo-Json -Depth 4 -Compress
`;
}

function buildPatternActionScript({ hwnd, pid, createdAt, role, name, x, y, mode, value = '' }) {
    const safeName = String(name || '').replace(/'/g, "''");
    const safeRole = String(role || '').replace(/'/g, "''");
    const safeCreated = String(createdAt || '').replace(/'/g, "''");
    const safeValue = String(value || '').replace(/'/g, "''");

    return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ErrorActionPreference = 'SilentlyContinue'

# Verify bound target process still matches PID + creation time
if (${Number(pid) || 0} -gt 0 -and '${safeCreated}' -ne '') {
  try {
    $p = Get-Process -Id ${Number(pid)} -ErrorAction Stop
    $nowCreated = $p.StartTime.ToUniversalTime().ToString('o')
    if ($nowCreated -ne '${safeCreated}') {
      @{ ok = $false; status = 'stale_target'; method = 'none'; detail = 'Process PID reused.' } | ConvertTo-Json -Compress
      exit 0
    }
  } catch {
    @{ ok = $false; status = 'stale_target'; method = 'none'; detail = 'Bound process exited.' } | ConvertTo-Json -Compress
    exit 0
  }
}

$pt = New-Object System.Windows.Point(${Number(x) || 0}, ${Number(y) || 0})
$el = [System.Windows.Automation.AutomationElement]::FromPoint($pt)
if (-not $el) {
  @{ ok = $false; status = 'not_found'; method = 'none'; detail = 'No element at cached position.' } | ConvertTo-Json -Compress
  exit 0
}

if ([bool]$el.Current.IsPassword) {
  @{ ok = $false; status = 'blocked_password'; method = 'none'; detail = 'Refusing to interact with password field.' } | ConvertTo-Json -Compress
  exit 0
}

$actualName = [string]$el.Current.Name
if ('${safeName}' -ne '' -and $actualName -ne '' -and $actualName -ne '${safeName}' -and -not $actualName.Contains('${safeName}') -and -not '${safeName}'.Contains($actualName)) {
  @{ ok = $false; status = 'stale_target'; method = 'none'; detail = "Expected '${safeName}' but found '$actualName'" } | ConvertTo-Json -Compress
  exit 0
}

$beforeTitle = ''
$beforeFocus = ''
try {
  $win = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${Number(hwnd) || 0})
  if ($win) { $beforeTitle = [string]$win.Current.Name }
  $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($fe) { $beforeFocus = [string]$fe.Current.Name }
} catch {}

if ('${mode}' -eq 'click') {
  $inv = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
    $inv.Invoke()
    $changed = $false
    $elapsed = 0
    while ($elapsed -lt ${READBACK_WAIT_MS}) {
      Start-Sleep -Milliseconds ${READBACK_STEP_MS}
      $elapsed += ${READBACK_STEP_MS}
      $afterTitle = ''
      $afterFocus = ''
      try {
        $win2 = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${Number(hwnd) || 0})
        if ($win2) { $afterTitle = [string]$win2.Current.Name }
        $fe2 = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($fe2) { $afterFocus = [string]$fe2.Current.Name }
      } catch {}
      if (($afterTitle -ne $beforeTitle) -or ($afterFocus -ne $beforeFocus)) {
        $changed = $true
        break
      }
      if ($elapsed -ge 200) { break }
    }
    @{ ok = $true; status = $(if ($changed) { 'verified' } else { 'invoked' }); method = 'InvokePattern'; changed = $changed } | ConvertTo-Json -Compress
    exit 0
  }
  $tog = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tog)) {
    $b = $tog.Current.ToggleState
    $tog.Toggle()
    $a = $tog.Current.ToggleState
    @{ ok = $true; status = $(if ($a -ne $b) { 'verified' } else { 'did_nothing' }); method = 'TogglePattern' } | ConvertTo-Json -Compress
    exit 0
  }
  $sel = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) {
    $sel.Select()
    $elapsed = 0
    $selected = $false
    while ($elapsed -lt 300) {
      if ($sel.Current.IsSelected) { $selected = $true; break }
      Start-Sleep -Milliseconds ${READBACK_STEP_MS}
      $elapsed += ${READBACK_STEP_MS}
    }
    @{ ok = $true; status = $(if ($selected) { 'verified' } else { 'did_nothing' }); method = 'SelectionItemPattern' } | ConvertTo-Json -Compress
    exit 0
  }
  $exp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$exp)) {
    $b = $exp.Current.ExpandCollapseState
    if ($b -eq 'Collapsed') { $exp.Expand() } else { $exp.Collapse() }
    $a = $exp.Current.ExpandCollapseState
    @{ ok = $true; status = $(if ($a -ne $b) { 'verified' } else { 'did_nothing' }); method = 'ExpandCollapsePattern' } | ConvertTo-Json -Compress
    exit 0
  }

  # Only use Win32 PostMessage for native classic controls; Chromium/Electron/WebView2 ignore
  # synthetic background mouse messages, so let those fall through to a real pointer click.
  $targetProc = ''
  try { $targetProc = (Get-Process -Id ${Number(pid) || 0} -ErrorAction SilentlyContinue).ProcessName.ToLower() } catch {}
  $isSandboxedBrowser = $targetProc -match 'chrome|msedge|brave|firefox|electron|whatsapp|code'
  if (${Number(hwnd) || 0} -gt 0 -and -not $isSandboxedBrowser) {
    try {
      if (-not ([System.Management.Automation.PSTypeName]'Win32BgClick').Type) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public struct POINT { public int X; public int Y; }
public class Win32BgClick {
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
"@
      }
      $h = [IntPtr]${Number(hwnd)}
      $cp = New-Object POINT
      $cp.X = ${Number(x) || 0}
      $cp.Y = ${Number(y) || 0}
      [Win32BgClick]::ScreenToClient($h, [ref]$cp) | Out-Null
      $lparam = [IntPtr]((($cp.Y -band 0xFFFF) -shl 16) -bor ($cp.X -band 0xFFFF))
      [Win32BgClick]::PostMessage($h, 0x0201, [IntPtr]1, $lparam) | Out-Null
      Start-Sleep -Milliseconds 30
      [Win32BgClick]::PostMessage($h, 0x0202, [IntPtr]0, $lparam) | Out-Null
      @{ ok = $true; status = 'invoked'; method = 'PostMessage' } | ConvertTo-Json -Compress
      exit 0
    } catch {}
  }

  @{ ok = $false; status = 'no_pattern'; method = 'none'; detail = "No invoke pattern for ${safeRole}" } | ConvertTo-Json -Compress
  exit 0
}

if ('${mode}' -eq 'fill') {
  $vp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    if ($vp.Current.IsReadOnly) {
      @{ ok = $false; status = 'read_only'; method = 'ValuePattern'; detail = 'Field is read-only.' } | ConvertTo-Json -Compress
      exit 0
    }
    $vp.SetValue('${safeValue}')
    # Freefall 25ms polling readback (returns on first change; skips huge documents)
    $matched = $false
    $readback = ''
    if ('${safeValue}'.Length -le ${MAX_READBACK_CHARS}) {
      $elapsed = 0
      while ($elapsed -lt ${READBACK_WAIT_MS}) {
        $readback = [string]$vp.Current.Value
        if ($readback.Contains('${safeValue}') -or ('${safeValue}' -eq '' -and $readback -eq '')) {
          $matched = $true
          break
        }
        Start-Sleep -Milliseconds ${READBACK_STEP_MS}
        $elapsed += ${READBACK_STEP_MS}
      }
    } else {
      $matched = $true
    }
    @{ ok = $true; status = $(if ($matched) { 'verified' } else { 'did_nothing' }); method = 'ValuePattern'; readback = $readback } | ConvertTo-Json -Compress
    exit 0
  }
  @{ ok = $false; status = 'no_pattern'; method = 'none'; detail = 'No ValuePattern available.' } | ConvertTo-Json -Compress
  exit 0
}
`;
}

// Persistent PowerShell worker at BelowNormal priority (no process spawn CPU spikes!)
const WORKER_BOOTSTRAP = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ErrorActionPreference = 'SilentlyContinue'
try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch {}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $script = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$req.b64))
    $out = Invoke-Expression $script
    $resp = @{ id = $req.id; ok = $true; out = ($out -join "\`n") } | ConvertTo-Json -Compress -Depth 2
  } catch {
    $resp = @{ id = $req.id; ok = $false; err = $_.Exception.Message } | ConvertTo-Json -Compress -Depth 2
  }
  [Console]::Out.WriteLine($resp)
  [Console]::Out.Flush()
}
`;

class PersistentUIAWorker {
    constructor() {
        this.proc = null;
        this.buffer = '';
        this.nextId = 1;
        this.pending = new Map();
    }

    _ensure() {
        if (this.proc && !this.proc.killed && this.proc.stdin.writable) return;
        const encoded = Buffer.from(WORKER_BOOTSTRAP, 'utf16le').toString('base64');
        this.proc = spawn(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
            { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
        );
        this.buffer = '';
        this.proc.stdout.on('data', (chunk) => {
            this.buffer += chunk.toString('utf8');
            let idx;
            while ((idx = this.buffer.indexOf('\n')) >= 0) {
                const line = this.buffer.slice(0, idx).trim();
                this.buffer = this.buffer.slice(idx + 1);
                if (!line) continue;
                try {
                    const msg = JSON.parse(line);
                    const entry = this.pending.get(msg.id);
                    if (entry) {
                        clearTimeout(entry.timer);
                        this.pending.delete(msg.id);
                        if (msg.ok) entry.resolve(String(msg.out || '').trim());
                        else entry.reject(new Error(msg.err || 'UIA worker error'));
                    }
                } catch {}
            }
        });
        this.proc.on('exit', () => {
            for (const entry of this.pending.values()) {
                clearTimeout(entry.timer);
                entry.reject(new Error('UIA worker exited'));
            }
            this.pending.clear();
            this.proc = null;
        });
    }

    run(script, timeoutMs = 8000) {
        this._ensure();
        const id = this.nextId++;
        const b64 = Buffer.from(script, 'utf8').toString('base64');
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error('UIA worker timed out'));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.proc.stdin.write(JSON.stringify({ id, b64 }) + '\n');
        });
    }

    shutdown() {
        if (this.proc) {
            try { this.proc.kill(); } catch {}
            this.proc = null;
        }
        for (const entry of this.pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(new Error('UIA worker shut down'));
        }
        this.pending.clear();
    }
}

const sharedWorker = new PersistentUIAWorker();

function runPowerShell(script, timeoutMs = 8000) {
    if (process.platform !== 'win32') return Promise.resolve('');
    return sharedWorker.run(script, timeoutMs).catch(() => {
        return new Promise((resolve, reject) => {
            const child = spawn(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-Command', '-'],
                { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
            );
            let stdout = '';
            let stderr = '';
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                try { child.kill(); } catch {}
                reject(new Error('PowerShell UIA fallback timed out'));
            }, timeoutMs);
            child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
            child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
            child.on('error', (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            });
            child.on('close', (code) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (code !== 0 && !stdout.trim()) {
                    return reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`));
                }
                resolve(stdout.trim());
            });
            child.stdin.write(script + '\n');
            child.stdin.end();
        });
    });
}

function buildSwitchTabScript(tabQuery = '', windowTitle = 'Chrome') {
    const safeTab = String(tabQuery || '').replace(/'/g, "''").toLowerCase();
    const safeWin = String(windowTitle || 'Chrome').replace(/'/g, "''").toLowerCase();
    return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ErrorActionPreference = 'SilentlyContinue'

$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
$target = $null
foreach ($w in $wins) {
  if ($w.Current.Name -and $w.Current.Name.ToLower().Contains('${safeWin}')) {
    $target = $w
    break
  }
}
if (-not $target) {
  @{ ok = $false; detail = 'Browser window not found' } | ConvertTo-Json -Compress
  exit 0
}
$tabStripCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Tab
)
$tabStrip = $target.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $tabStripCond)
$tabCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::TabItem
)
$tabs = if ($tabStrip) {
  $tabStrip.FindAll([System.Windows.Automation.TreeScope]::Children, $tabCond)
} else {
  $target.FindAll([System.Windows.Automation.TreeScope]::Children, $tabCond)
}
if (-not $tabs -or $tabs.Count -eq 0) {
  $tabs = $target.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCond)
}
$names = @()
foreach ($t in $tabs) {
  $n = [string]$t.Current.Name
  if ($n) { $names += $n }
  if ($n -and $n.ToLower().Contains('${safeTab}')) {
    $sel = $null
    if ($t.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) {
      $sel.Select()
      @{ ok = $true; tab = $n } | ConvertTo-Json -Compress
      exit 0
    }
    $inv = $null
    if ($t.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
      $inv.Invoke()
      @{ ok = $true; tab = $n } | ConvertTo-Json -Compress
      exit 0
    }
  }
}
@{ ok = $false; detail = "Tab '${safeTab}' not found"; available = ($names | Select-Object -First 15) } | ConvertTo-Json -Compress -Depth 3
`;
}

class DesktopUIAService {
    constructor({ execScript = runPowerShell, dryRun = process.env.DRY_RUN === 'true' } = {}) {
        this.execScript = execScript;
        this.dryRun = dryRun;
        this.refMap = new Map();
        this.boundTarget = null;
        this.lastWindowTitle = '';
    }

    setDryRun(enabled) {
        this.dryRun = Boolean(enabled);
    }

    invalidate() {
        this.refMap.clear();
    }

    getBoundTarget() {
        return this.boundTarget ? { ...this.boundTarget } : null;
    }

    async snapshot({ windowTitle = '', maxItems = 120 } = {}) {
        if (process.platform !== 'win32') {
            return {
                windowTitle: '',
                elements: [],
                tree: '',
                needsVisionFallback: true,
                reason: 'Windows UI Automation is only available on Windows.'
            };
        }

        const raw = await this.execScript(buildSnapshotScript(windowTitle, maxItems));
        let parsed = { windowTitle: '', elements: [] };
        if (raw) {
            try {
                parsed = JSON.parse(raw);
            } catch {
                return {
                    windowTitle: '',
                    elements: [],
                    tree: '',
                    needsVisionFallback: true,
                    reason: 'Failed to parse UIA accessibility tree.'
                };
            }
        }

        if (parsed.refused) {
            return {
                windowTitle: parsed.windowTitle || '',
                elements: [],
                tree: '',
                needsVisionFallback: true,
                reason: `Refused shared ${parsed.refused} frame; target the specific app window.`
            };
        }

        const elements = Array.isArray(parsed.elements)
            ? parsed.elements
            : parsed.elements
                ? [parsed.elements]
                : [];

        this.refMap.clear();
        for (const el of elements) {
            this.refMap.set(el.ref, el);
        }

        this.boundTarget = parsed.pid
            ? {
                windowTitle: parsed.windowTitle || '',
                processName: parsed.processName || '',
                pid: Number(parsed.pid) || 0,
                hwnd: Number(parsed.hwnd) || 0,
                createdAt: parsed.createdAt || ''
            }
            : null;
        this.lastWindowTitle = parsed.windowTitle || '';

        const tree = formatUIAElements(elements);
        const needsVisionFallback = elements.length < 2;

        return {
            windowTitle: this.lastWindowTitle,
            isModal: Boolean(parsed.isModal),
            target: this.getBoundTarget(),
            elements,
            tree,
            needsVisionFallback,
            reason: needsVisionFallback
                ? 'Active window did not expose enough UI accessibility elements.'
                : null
        };
    }

    getElement(ref) {
        const check = validateRef(ref);
        if (!check.ok) return null;
        return this.refMap.get(check.ref) || null;
    }

    async clickRef(ref) {
        const check = validateRef(ref);
        if (!check.ok) throw new Error(check.error);

        const el = this.refMap.get(check.ref);
        if (!el) {
            throw new Error(`Ref "${check.ref}" is missing or stale (screen changed). Run desktop_ui snapshot first.`);
        }
        if (el.isPassword) {
            throw new Error('Blocked: refusing to interact with a password field.');
        }
        if (this.dryRun) {
            return `[DRY-RUN] Would click ${el.role} "${el.name}" (${check.ref})`;
        }

        let patternRes = null;
        if (process.platform === 'win32' && this.boundTarget) {
            try {
                const raw = await this.execScript(
                    buildPatternActionScript({
                        hwnd: this.boundTarget.hwnd,
                        pid: this.boundTarget.pid,
                        createdAt: this.boundTarget.createdAt,
                        role: el.role,
                        name: el.name,
                        x: el.x,
                        y: el.y,
                        mode: 'click'
                    }),
                    6000
                );
                if (raw) patternRes = JSON.parse(raw);
            } catch {}
        }

        if (patternRes && patternRes.status === 'blocked_password') {
            throw new Error('Blocked: refusing to interact with a password field.');
        }
        if (patternRes && patternRes.status === 'stale_target') {
            this.invalidate();
            throw new Error(`stale_target: ${patternRes.detail || 'Element changed'}. Run snapshot again.`);
        }

        if (patternRes && patternRes.ok) {
            this.invalidate();
            const label = patternRes.status === 'did_nothing' ? 'did nothing' : patternRes.status;
            return `Clicked ${el.role} "${el.name}" (${check.ref}) via ${patternRes.method} [${label}]`;
        }

        const EnhancedAutomationService = require('./EnhancedAutomationService');
        const input = new EnhancedAutomationService();
        await input.click(el.x, el.y, 'left', false);
        this.invalidate();
        return `Clicked ${el.role} "${el.name}" (${check.ref}) via pointer fallback`;
    }

    async fillRef(ref, text, { pressEnter = false } = {}) {
        const check = validateRef(ref);
        if (!check.ok) throw new Error(check.error);

        const el = this.refMap.get(check.ref);
        if (!el) {
            throw new Error(`Ref "${check.ref}" is missing or stale (screen changed). Run desktop_ui snapshot first.`);
        }
        if (el.isPassword) {
            throw new Error('Blocked: refusing to read or write a password field.');
        }
        if (this.dryRun) {
            return `[DRY-RUN] Would fill ${el.role} "${el.name}" (${check.ref}) with "${String(text || '').slice(0, 40)}"`;
        }

        const valueStr = String(text || '');

        let patternRes = null;
        if (process.platform === 'win32' && this.boundTarget) {
            try {
                const raw = await this.execScript(
                    buildPatternActionScript({
                        hwnd: this.boundTarget.hwnd,
                        pid: this.boundTarget.pid,
                        createdAt: this.boundTarget.createdAt,
                        role: el.role,
                        name: el.name,
                        x: el.x,
                        y: el.y,
                        mode: 'fill',
                        value: valueStr
                    }),
                    6000
                );
                if (raw) patternRes = JSON.parse(raw);
            } catch {}
        }

        if (patternRes && patternRes.status === 'blocked_password') {
            throw new Error('Blocked: refusing to write a password field.');
        }
        if (patternRes && patternRes.status === 'stale_target') {
            this.invalidate();
            throw new Error(`stale_target: ${patternRes.detail || 'Element changed'}. Run snapshot again.`);
        }

        if (patternRes && patternRes.ok) {
            if (pressEnter) {
                const EnhancedAutomationService = require('./EnhancedAutomationService');
                const input = new EnhancedAutomationService();
                await input.pressKey('enter');
            }
            this.invalidate();
            const label = patternRes.status === 'did_nothing' ? 'did nothing' : 'verified';
            return `Filled ${el.role} "${el.name}" (${check.ref}) via ValuePattern [${label}]`;
        }

        const EnhancedAutomationService = require('./EnhancedAutomationService');
        const input = new EnhancedAutomationService();
        await input.click(el.x, el.y, 'left', false);
        await new Promise((r) => setTimeout(r, 120));
        await input.pressKey('ctrl+a');
        await input.paste(valueStr);
        if (pressEnter) {
            await new Promise((r) => setTimeout(r, 100));
            await input.pressKey('enter');
        }
        this.invalidate();
        return `Filled ${el.role} "${el.name}" (${check.ref}) via paste fallback`;
    }

    async switchTab(tabQuery, windowTitle = 'Chrome') {
        const q = String(tabQuery || '').trim();
        if (!q) throw new Error('Tab name is required.');
        const raw = await this.execScript(buildSwitchTabScript(q, windowTitle), 6000);
        const res = raw ? JSON.parse(raw) : { ok: false, detail: 'No response' };
        this.invalidate();
        if (!res.ok) {
            const avail = Array.isArray(res.available) && res.available.length > 0
                ? ` (open tabs: ${res.available.join(', ')})`
                : '';
            return `${res.detail || 'Tab not found'}${avail}`;
        }
        return `Switched to tab: ${res.tab}`;
    }

    async clickByName(name, { controlType = '', windowTitle = '', activate = false } = {}) {
        const q = String(name || '').trim().toLowerCase();
        if (!q) throw new Error('Control name is required.');
        const snap = await this.snapshot({ windowTitle });
        if (snap.needsVisionFallback) {
            return `NEEDS_SCREEN_SHARE: ${snap.reason}`;
        }
        const typeFilter = String(controlType || '').trim().toLowerCase();
        const match = snap.elements.find((el) => {
            const nameMatch = String(el.name || '').toLowerCase().includes(q)
                || String(el.automationId || '').toLowerCase().includes(q);
            const typeMatch = !typeFilter || String(el.role || '').toLowerCase().includes(typeFilter);
            return nameMatch && typeMatch;
        });
        if (!match) {
            return `Control not found: "${name}" in "${snap.windowTitle}"`;
        }
        const res = await this.clickRef(match.ref);
        // In File Explorer, a single click only selects a folder ListItem — press Enter to open it
        const isExplorerListItem = String(snap.target?.processName || '').toLowerCase() === 'explorer'
            && String(match.role || '').toLowerCase() === 'listitem';
        if ((activate || isExplorerListItem) && !this.dryRun) {
            const EnhancedAutomationService = require('./EnhancedAutomationService');
            const input = new EnhancedAutomationService();
            await new Promise((r) => setTimeout(r, 80));
            await input.pressKey('enter');
            this.invalidate();
            return `${res} + opened (Enter)`;
        }
        return res;
    }

    async fillByName(name, value, { windowTitle = '', pressEnter = false } = {}) {
        const q = String(name || '').trim().toLowerCase();
        const snap = await this.snapshot({ windowTitle });
        if (snap.needsVisionFallback) {
            return `NEEDS_SCREEN_SHARE: ${snap.reason}`;
        }
        const match = q
            ? snap.elements.find((el) => String(el.name || '').toLowerCase().includes(q) || String(el.automationId || '').toLowerCase().includes(q))
            : snap.elements.find((el) => el.role === 'edit' || el.role === 'document' || el.role === 'combobox');
        if (!match) {
            return `Input field not found: "${name}" in "${snap.windowTitle}"`;
        }
        return await this.fillRef(match.ref, value, { pressEnter });
    }

    shutdown() {
        sharedWorker.shutdown();
    }
}

module.exports = {
    DesktopUIAService,
    formatUIAElements,
    validateRef,
    isRefusedProcess,
    REFUSED_PROCESS_NAMES,
    MAX_READBACK_CHARS,
    READBACK_WAIT_MS,
    READBACK_STEP_MS,
    buildSnapshotScript,
    buildPatternActionScript
};
