$ErrorActionPreference = 'Stop'

$ServerAddress = [System.Net.IPAddress]::Loopback
$ServerPort = 2408
$HttpBase = 'http://127.0.0.1:8080'
$TestMac = '02:00:00:00:00:01'
$SessionId = [Guid]::NewGuid().ToString('N')
$Client = [System.Net.Sockets.TcpClient]::new()
$Job = $null

function Read-QhnpLine {
    param([System.Net.Sockets.NetworkStream]$Stream)

    $Bytes = [System.Collections.Generic.List[byte]]::new()
    while ($true) {
        $Value = $Stream.ReadByte()
        if ($Value -lt 0) {
            if ($Bytes.Count -eq 0) { return $null }
            break
        }
        if ($Value -eq 10) { break }
        if ($Value -ne 13) { [void]$Bytes.Add([byte]$Value) }
        if ($Bytes.Count -gt 16384) { throw 'QHNP header line exceeded the test limit.' }
    }
    return [System.Text.Encoding]::ASCII.GetString($Bytes.ToArray())
}

function Read-QhnpFrame {
    param([System.Net.Sockets.NetworkStream]$Stream)

    $StartLine = Read-QhnpLine -Stream $Stream
    if ($null -eq $StartLine) { throw 'Connection closed before a QHNP frame arrived.' }
    $Headers = @{}
    while ($true) {
        $Line = Read-QhnpLine -Stream $Stream
        if ($null -eq $Line) { throw 'Connection closed while reading QHNP headers.' }
        if ($Line.Length -eq 0) { break }
        $Colon = $Line.IndexOf(':')
        if ($Colon -gt 0) { $Headers[$Line.Substring(0, $Colon).Trim().ToLowerInvariant()] = $Line.Substring($Colon + 1).Trim() }
    }

    $BodyLength = 0
    if ($Headers.ContainsKey('content-length')) {
        $BodyLength = [int]$Headers['content-length']
        if ($BodyLength -lt 0 -or $BodyLength -gt 1048576) { throw 'Invalid QHNP body length in server response.' }
    }
    $BodyBytes = New-Object byte[] $BodyLength
    $ReadTotal = 0
    while ($ReadTotal -lt $BodyLength) {
        $ReadNow = $Stream.Read($BodyBytes, $ReadTotal, $BodyLength - $ReadTotal)
        if ($ReadNow -le 0) { throw 'Connection closed while reading QHNP body.' }
        $ReadTotal += $ReadNow
    }

    return [pscustomobject]@{
        StartLine = $StartLine
        Headers = $Headers
        Body = [System.Text.Encoding]::UTF8.GetString($BodyBytes)
    }
}

function Send-QhnpFrame {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [string]$Type,
        [string]$Body = ''
    )

    $BodyBytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $Header = "QHNP/1.0 $Type`r`nMessage-ID: $SessionId`r`nX-Token: $SessionId`r`nMAC: $TestMac`r`n"
    if ($BodyBytes.Length -gt 0) { $Header += "Content-Length: $($BodyBytes.Length)`r`n" }
    $Header += "`r`n"
    $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
    $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
    if ($BodyBytes.Length -gt 0) { $Stream.Write($BodyBytes, 0, $BodyBytes.Length) }
    $Stream.Flush()
}

function Assert-Equal {
    param([string]$Actual, [string]$Expected, [string]$Name)
    if ($Actual -ne $Expected) { throw "$Name failed (received an unexpected value)." }
}

function Invoke-PowerSmokeTest {
    param([string]$DeviceId, [string]$State, [string]$ExpectedCommand)

    $JsonBody = (@{ deviceId = $DeviceId; state = $State } | ConvertTo-Json -Compress)
    $Job = Start-Job -ScriptBlock {
        param($Url, $Body)
        Invoke-RestMethod -Method Post -Uri "$Url/device/power" -ContentType 'application/json' -Body $Body
    } -ArgumentList $HttpBase, $JsonBody

    try {
        $Frame = Read-QhnpFrame -Stream $Client.GetStream()
        Assert-Equal -Actual $Frame.StartLine -Expected 'QHNP/1.0 API-REQUEST' -Name 'Power API-REQUEST'
        if ($Frame.Body -notmatch "(?:^|&)cmd=$ExpectedCommand(?:&|$)") { throw 'Power command body did not contain the expected command.' }
        if ($Frame.Headers['x-token'] -ne $SessionId) { throw 'Power API-REQUEST did not reuse the session token.' }

        Send-QhnpFrame -Stream $Client.GetStream() -Type 'API-RESPONSE' -Body '{"data":{"accepted":true},"error":0,"message":"SUCCESS"}'
        if (-not (Wait-Job -Job $Job -Timeout 5)) { throw 'HTTP power request did not complete.' }
        $Result = Receive-Job -Job $Job -ErrorAction Stop
        if ($Result.error -ne 0) { throw 'HTTP power endpoint returned a non-success response.' }
    }
    finally {
        Remove-Job -Job $Job -Force -ErrorAction SilentlyContinue
    }
}

try {
    $Client.ReceiveTimeout = 10000
    $Client.SendTimeout = 10000
    $Client.Connect($ServerAddress, $ServerPort)
    $Stream = $Client.GetStream()

    $Connect = "QHNP/1.0 CONNECT`r`nMAC: $TestMac`r`nMessage-ID: $SessionId`r`n`r`n"
    $ConnectBytes = [System.Text.Encoding]::ASCII.GetBytes($Connect)
    $Stream.Write($ConnectBytes, 0, $ConnectBytes.Length)
    $Stream.Flush()

    $Ack = Read-QhnpFrame -Stream $Stream
    Assert-Equal -Actual $Ack.StartLine -Expected 'QHNP/1.0 OK' -Name 'CONNECT response'
    Assert-Equal -Actual $Ack.Headers['message-id'] -Expected $SessionId -Name 'CONNECT Message-ID echo'

    $InventoryRequest = Read-QhnpFrame -Stream $Stream
    Assert-Equal -Actual $InventoryRequest.StartLine -Expected 'QHNP/1.0 API-REQUEST' -Name 'Inventory request'
    Assert-Equal -Actual $InventoryRequest.Body -Expected 'do=getalldev&level=front' -Name 'Inventory command'
    Assert-Equal -Actual $InventoryRequest.Headers['x-token'] -Expected $SessionId -Name 'Inventory session token'

    $InventoryJson = '{"data":{"devices":"LOCAL-SMOKE-DEVICE"},"error":0,"message":"SUCCESS"}'
    Send-QhnpFrame -Stream $Stream -Type 'API-RESPONSE' -Body $InventoryJson

    $Devices = Invoke-RestMethod -Uri "$HttpBase/devices" -Method Get
    Assert-Equal -Actual $Devices.data.devices -Expected 'LOCAL-SMOKE-DEVICE' -Name 'HTTP device inventory'

    Send-QhnpFrame -Stream $Stream -Type 'KEEP-ALIVE'
    $KeepAliveAck = Read-QhnpFrame -Stream $Stream
    Assert-Equal -Actual $KeepAliveAck.StartLine -Expected 'QHNP/1.0 OK' -Name 'KEEP-ALIVE response'
    Assert-Equal -Actual $KeepAliveAck.Headers['message-id'] -Expected $SessionId -Name 'KEEP-ALIVE Message-ID echo'

    Invoke-PowerSmokeTest -DeviceId 'LOCAL-SMOKE-DEVICE' -State 'on' -ExpectedCommand '1'
    Invoke-PowerSmokeTest -DeviceId 'LOCAL-SMOKE-DEVICE' -State 'off' -ExpectedCommand '2'

    Write-Host 'PASS CONNECT / Message-ID / synthetic MAC'
    Write-Host 'PASS getalldev request and HTTP /devices'
    Write-Host 'PASS KEEP-ALIVE response'
    Write-Host 'PASS HTTP power on and off over QHNP'
}
finally {
    if ($null -ne $Job) { Remove-Job -Job $Job -Force -ErrorAction SilentlyContinue }
    $Client.Dispose()
}
