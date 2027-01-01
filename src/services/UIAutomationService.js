// src/services/UIAutomationService.js
// Native Windows UI Automation (UIA) wrapper for accurate semantic button/field actions.
// Uses JSON passed over stdin to PowerShell to avoid any shell/quote injection.

const { spawn } = require('child_process');

const PS_SCRIPT = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$inputJson = [Console]::In.ReadToEnd()
$req = $inputJson | ConvertFrom-Json

$root = [System.Windows.Automation.AutomationElement]::RootElement
$targetWin = $null

if ($req.windowTitle) {
    $procs = Get-Process | Where-Object { $_.MainWindowTitle -like "*$($req.windowTitle)*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($procs) {
        $targetWin = [System.Windows.Automation.AutomationElement]::FromHandle($procs.MainWindowHandle)
    }
}
if (-not $targetWin) {
    Add-Type -TypeDefinition @"
    using System;
    using System.Runtime.InteropServices;
    public class Win32Fg {
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    }
"@
    $fg = [Win32Fg]::GetForegroundWindow()
    if ($fg -ne [IntPtr]::Zero) {
        $targetWin = [System.Windows.Automation.AutomationElement]::FromHandle($fg)
    }
}

if (-not $targetWin) {
    @{ success = $false; error = "Target window not found" } | ConvertTo-Json -Compress
    exit 0
}

$interactiveTypes = @(
    [System.Windows.Automation.ControlType]::Button,
    [System.Windows.Automation.ControlType]::Edit,
    [System.Windows.Automation.ControlType]::Document,
    [System.Windows.Automation.ControlType]::ComboBox,
    [System.Windows.Automation.ControlType]::CheckBox,
    [System.Windows.Automation.ControlType]::RadioButton,
    [System.Windows.Automation.ControlType]::Hyperlink,
    [System.Windows.Automation.ControlType]::MenuItem,
    [System.Windows.Automation.ControlType]::TabItem,
    [System.Windows.Automation.ControlType]::ListItem,
    [System.Windows.Automation.ControlType]::SplitButton
)

function Get-Center($el) {
    $r = $el.Current.BoundingRectangle
    if ([double]::IsInfinity($r.Left) -or $r.Width -le 0 -or $r.Height -le 0) {
        return @{ x = 0; y = 0; width = 0; height = 0; valid = $false }
    }
    return @{
        x = [int][Math]::Round($r.Left + ($r.Width / 2))
        y = [int][Math]::Round($r.Top + ($r.Height / 2))
        width = [int][Math]::Round($r.Width)
        height = [int][Math]::Round($r.Height)
        valid = $true
    }
}

$cond = [System.Windows.Automation.Condition]::TrueCondition
$all = $targetWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)

function Get-TypeName($el) {
    $ct = $el.Current.ControlType
    if ($ct) { return ($ct.ProgrammaticName -replace '^ControlType\\.', '') }
    return ''
}

if ($req.action -eq 'list') {
    $max = if ($req.maxElements) { [int]$req.maxElements } else { 50 }
    $items = @()
    foreach ($el in $all) {
        if ($items.Count -ge $max) { break }
        if ($el.Current.IsOffscreen) { continue }
        $t = Get-TypeName $el
        if ($t -notin @('Button','Edit','Document','ComboBox','CheckBox','RadioButton','Hyperlink','MenuItem','TabItem','ListItem','SplitButton')) { continue }
        $name = [string]$el.Current.Name
        if ([string]::IsNullOrWhiteSpace($name) -and $t -notin @('Edit','Document','ComboBox')) { continue }
        $c = Get-Center $el
        if (-not $c.valid) { continue }
        $items += @{
            name = $name
            controlType = $t
            automationId = [string]$el.Current.AutomationId
            x = $c.x
            y = $c.y
            width = $c.width
            height = $c.height
        }
    }
    @{ success = $true; window = [string]$targetWin.Current.Name; elements = $items } | ConvertTo-Json -Depth 4 -Compress
    exit 0
}

$wantedName = [string]$req.name
$wantedType = [string]$req.controlType
$exactMatch = $null
$partialMatch = $null

foreach ($el in $all) {
    if ($el.Current.IsOffscreen) { continue }
    $t = Get-TypeName $el
    if ($wantedType -and $t -ne $wantedType) { continue }
    if ($req.action -eq 'fill' -and -not $wantedType -and $t -notin @('Edit','Document','ComboBox')) { continue }
    $n = [string]$el.Current.Name
    $aid = [string]$el.Current.AutomationId
    if ($wantedName) {
        if ($n.Equals($wantedName, 'OrdinalIgnoreCase') -or $aid.Equals($wantedName, 'OrdinalIgnoreCase')) {
            $exactMatch = $el
            break
        }
        if (-not $partialMatch -and ($n -like "*$wantedName*" -or $aid -like "*$wantedName*")) {
            $partialMatch = $el
        }
    } elseif ($req.action -eq 'fill') {
        $partialMatch = $el
        break
    }
}

$match = if ($exactMatch) { $exactMatch } else { $partialMatch }
if (-not $match) {
    @{ success = $false; error = "Element not found: $wantedName" } | ConvertTo-Json -Compress
    exit 0
}

$c = Get-Center $match
$matchName = [string]$match.Current.Name
$matchType = Get-TypeName $match

if ($req.action -eq 'click') {
    $invoked = $false
    $method = 'bounds'
    $pat = $null
    if ($match.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) {
        $pat.Invoke()
        $invoked = $true
        $method = 'invoke_pattern'
    } elseif ($match.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pat)) {
        $pat.Select()
        $invoked = $true
        $method = 'selection_pattern'
    } elseif ($match.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pat)) {
        $pat.Toggle()
        $invoked = $true
        $method = 'toggle_pattern'
    } elseif ($match.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pat)) {
        $pat.Expand()
        $invoked = $true
        $method = 'expand_pattern'
    }
    @{
        success = $true
        invoked = $invoked
        method = $method
        name = $matchName
        controlType = $matchType
        x = $c.x
        y = $c.y
        hasBounds = $c.valid
    } | ConvertTo-Json -Compress
    exit 0
}

if ($req.action -eq 'fill') {
    $filled = $false
    $method = 'bounds'
    $pat = $null
    if ($match.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pat)) {
        if (-not $pat.Current.IsReadOnly) {
            $pat.SetValue([string]$req.value)
            $filled = $true
            $method = 'value_pattern'
        }
    }
    if (-not $filled) {
        try { $match.SetFocus() } catch {}
    }
    @{
        success = $true
        filled = $filled
        method = $method
        name = $matchName
        controlType = $matchType
        x = $c.x
        y = $c.y
        hasBounds = $c.valid
    } | ConvertTo-Json -Compress
    exit 0
}

@{ success = $false; error = "Unknown UIA action" } | ConvertTo-Json -Compress
`;

function runUIA(payload, timeoutMs = 8000) {
    if (process.platform !== 'win32') {
        return Promise.resolve({ success: false, error: 'UI Automation is only supported on Windows.' });
    }

    return new Promise((resolve) => {
        const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', PS_SCRIPT], {
            windowsHide: true
        });
        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                try { proc.kill(); } catch {}
                resolve({ success: false, error: 'UI Automation timed out' });
            }
        }, timeoutMs);

        proc.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
        proc.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

        proc.on('error', (err) => {
            clearTimeout(timer);
            if (!settled) {
                settled = true;
                resolve({ success: false, error: err.message });
            }
        });

        proc.on('close', () => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            const trimmed = stdout.trim();
            if (!trimmed) {
                resolve({ success: false, error: stderr.trim() || 'No response from UI Automation' });
                return;
            }
            try {
                // Take the last JSON line in case PowerShell emitted warnings
                const lines = trimmed.split(/\r?\n/).filter(Boolean);
                resolve(JSON.parse(lines[lines.length - 1]));
            } catch (e) {
                resolve({ success: false, error: `Invalid UIA output: ${e.message}` });
            }
        });

        proc.stdin.end(JSON.stringify(payload), 'utf8');
    });
}

class UIAutomationService {
    async listElements({ windowTitle = '', maxElements = 50 } = {}) {
        return runUIA({ action: 'list', windowTitle, maxElements });
    }

    async clickElement({ name, controlType = '', windowTitle = '' } = {}) {
        if (!name) return { success: false, error: 'Element name is required' };
        return runUIA({ action: 'click', name, controlType, windowTitle });
    }

    async fillElement({ name, value, controlType = '', windowTitle = '' } = {}) {
        return runUIA({ action: 'fill', name: name || '', value: String(value ?? ''), controlType, windowTitle });
    }
}

module.exports = new UIAutomationService();
