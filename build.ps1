param()
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }
$source = Join-Path $scriptDir "Launcher.cs"
$output = Join-Path $scriptDir "Sonora.exe"

Write-Host "Finding C# compiler..."

# Look for csc in .NET Framework directory
$frameworkDirs = Get-ChildItem -Path "$env:windir\Microsoft.NET\Framework64" -Filter "v4.0.30319" -ErrorAction SilentlyContinue
if (-not $frameworkDirs) {
    $frameworkDirs = Get-ChildItem -Path "$env:windir\Microsoft.NET\Framework" -Filter "v4.0.30319" -ErrorAction SilentlyContinue
}

$csc = $null
if ($frameworkDirs) {
    $cscCandidate = Join-Path $frameworkDirs[0].FullName "csc.exe"
    if (Test-Path $cscCandidate) {
        $csc = $cscCandidate
    }
}

if ($csc) {
    Write-Host "Using compiler: $csc"
    & $csc /nologo /target:winexe /out:$output $source
    Write-Host "Build finished with exit code: $LASTEXITCODE"
} else {
    Write-Host "csc.exe not found via path search, compiling with CodeDom..."
    $provider = New-Object Microsoft.CSharp.CSharpCodeProvider
    $params = New-Object System.CodeDom.Compiler.CompilerParameters
    $params.GenerateExecutable = $true
    $params.OutputAssembly = $output
    $params.CompilerOptions = "/target:winexe"
    $params.ReferencedAssemblies.Add("System.dll") | Out-Null
    $params.ReferencedAssemblies.Add("System.Core.dll") | Out-Null
    $params.ReferencedAssemblies.Add("System.Windows.Forms.dll") | Out-Null
    $params.ReferencedAssemblies.Add("System.Drawing.dll") | Out-Null
    $code = Get-Content -Path $source -Raw
    $res = $provider.CompileAssemblyFromSource($params, $code)
    if ($res.Errors.Count -gt 0) {
        foreach ($err in $res.Errors) {
            Write-Error $err.ToString()
        }
        exit 1
    } else {
        Write-Host "Build succeeded via CodeDom!"
    }
}
