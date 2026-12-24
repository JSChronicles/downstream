#Requires -Version 7.6
using namespace System.Management.Automation.Language
<#
.SYNOPSIS
Returns the offsets of literal versions in a module manifest supplied as JSON on stdin.
.DESCRIPTION
Reads syntax only. No manifest code is evaluated or imported.
#>
[CmdletBinding()]
param()


$ErrorActionPreference = 'Stop'
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$parseErrors = $null
$ast = [Parser]::ParseInput($request.text, [ref]$null, [ref]$parseErrors)
if ($parseErrors.Count -or $ast.EndBlock.Statements.Count -ne 1) {
    throw 'Invalid PowerShell data file'
}

function Get-LiteralValue {
    param([Ast]$Node)
    if ($Node -is [PipelineAst] -and $Node.PipelineElements.Count -eq 1) {
        $Node = $Node.PipelineElements[0]
    }
    if ($Node -is [CommandExpressionAst]) {
        $Node = $Node.Expression
    }
    return $Node
}

function Get-ManifestField {
    param([HashtableAst]$Table, [string]$Name)
    foreach ($pair in $Table.KeyValuePairs) {
        if ($pair.Item1 -is [StringConstantExpressionAst] -and $pair.Item1.Value -eq $Name) {
            return Get-LiteralValue $pair.Item2
        }
    }
}

function Get-RequiredModule {
    param([Ast]$Node)
    $value = Get-LiteralValue $Node
    if ($value -is [HashtableAst]) {
        $value
    } elseif ($value -is [ArrayExpressionAst]) {
        foreach ($statement in $value.SubExpression.Statements) {
            Get-RequiredModule $statement
        }
    } elseif ($value -is [ArrayLiteralAst]) {
        foreach ($item in $value.Elements) {
            Get-RequiredModule $item
        }
    }
}

$root = Get-LiteralValue $ast.EndBlock.Statements[0]
if ($root -isnot [HashtableAst]) { throw 'Expected a manifest hashtable' }

$versions = if ($request.dependency) {
    foreach ($module in (Get-RequiredModule (Get-ManifestField $root 'RequiredModules'))) {
        $name = Get-ManifestField $module 'ModuleName'
        if ($name -is [StringConstantExpressionAst] -and $name.Value -eq $request.dependency) {
            Get-ManifestField $module 'RequiredVersion'
            Get-ManifestField $module 'ModuleVersion'
        }
    }
} else {
    Get-ManifestField $root 'ModuleVersion'
}

$spans = foreach ($version in $versions) {
    if ($version -is [StringConstantExpressionAst] -and
        $version.Extent.Text -match '^["'']\d+(\.\d+){1,3}["'']$') {
        [pscustomobject]@{
            start = $version.Extent.StartOffset + 1
            end = $version.Extent.EndOffset - 1
        }
    }
}
ConvertTo-Json -InputObject @($spans) -Compress
