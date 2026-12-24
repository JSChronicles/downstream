#Requires -Version 7.6
using namespace System.Xml
using namespace System.Xml.Linq
<#
.SYNOPSIS
Returns source locations of literal Maven or NuGet versions from JSON on stdin.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$settings = [XmlReaderSettings]::new()
$settings.DtdProcessing = [DtdProcessing]::Prohibit
$settings.XmlResolver = $null
$inputText = [System.IO.StringReader]::new($request.text)
$reader = [XmlReader]::Create($inputText, $settings)
try {
    $root = [XDocument]::Load($reader, [LoadOptions]::SetLineInfo).Root
} finally {
    $reader.Dispose()
    $inputText.Dispose()
}

$ns = $root.Name.Namespace
$fields = if ($request.ecosystem -eq 'maven') {
    if (!$request.dependency) {
        $root.Element($ns + 'version')
    } else {
        foreach ($item in $root.Descendants($ns + 'dependency')) {
            $id = $item.Element($ns + 'groupId').Value + ':' + $item.Element($ns + 'artifactId').Value
            if ($id -ceq $request.dependency) { $item.Element($ns + 'version') }
        }
    }
} elseif ($request.dependency) {
    foreach ($item in $root.Descendants()) {
        if ($item.Name.LocalName -notin 'PackageReference','PackageVersion') { continue }
        if ($item.Attribute('Include').Value -eq $request.dependency -or
            $item.Attribute('Update').Value -eq $request.dependency) {
            $item.Attribute('Version')
            $item.Element($ns + 'Version')
        }
    }
} else {
    foreach ($group in $root.Descendants($ns + 'PropertyGroup')) {
        $group.Element($ns + 'Version')
    }
}

$locations = foreach ($field in $fields) {
    if ($null -eq $field -or $field.Value -notmatch '^\d+\.\d+\.\d+$') { continue }
    $info = [IXmlLineInfo]$field
    [pscustomobject]@{
        line = $info.LineNumber
        column = $info.LinePosition
        attribute = $field -is [XAttribute]
        value = $field.Value
    }
}
ConvertTo-Json -InputObject @($locations) -Compress
