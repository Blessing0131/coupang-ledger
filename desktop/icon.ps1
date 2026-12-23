param([Parameter(Mandatory=$true)][string]$Target)
Add-Type -AssemblyName System.Drawing
$stream=[System.IO.File]::Create($Target)
$writer=[IO.BinaryWriter]::new($stream)
$sizes=@(16,24,32,48,64,128,256)
$writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]$sizes.Count)
$offset=6+16*$sizes.Count
$payload=[IO.MemoryStream]::new()
try {
 foreach($n in $sizes){
    $b=[Drawing.Bitmap]::new($n,$n)
    $g=[Drawing.Graphics]::FromImage($b)
    $g.SmoothingMode='AntiAlias'
    $g.ScaleTransform([single]($n/64),[single]($n/64))
    $shape=[Drawing.Drawing2D.GraphicsPath]::new()
    $shape.AddArc(1,1,26,26,180,90);$shape.AddArc(37,1,26,26,270,90)
    $shape.AddArc(37,37,26,26,0,90);$shape.AddArc(1,37,26,26,90,90);$shape.CloseFigure()
    $jade=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(12,112,96))
    $pale=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(201,241,223))
    $gold=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(255,200,79))
    $g.FillPath($jade,$shape)
    $g.FillRectangle($pale,12,11,6,42)
    $g.FillRectangle([Drawing.Brushes]::White,20,11,32,42)
    $g.FillRectangle($jade,25,34,5,11)
    $g.FillRectangle($jade,33,27,5,18)
    $g.FillRectangle($jade,41,20,5,25)
    $g.FillRectangle($gold,25,11,8,10)
    $m=[IO.MemoryStream]::new()
    $b.Save($m,[Drawing.Imaging.ImageFormat]::Png)
    $writer.Write([byte]($n%256));$writer.Write([byte]($n%256));$writer.Write([uint16]0)
    $writer.Write([uint16]1);$writer.Write([uint16]32);$writer.Write([int]$m.Length);$writer.Write([int]$offset)
    $offset+=$m.Length
    $m.WriteTo($payload)
    foreach($resource in @($m,$g,$b,$shape,$jade,$pale,$gold)){$resource.Dispose()}
 }
 $payload.WriteTo($stream)
}finally{$payload.Dispose();$writer.Dispose();$stream.Dispose()}
