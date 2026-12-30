# Redraw the local product mark at the exact sizes used by the Windows shell.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$frames=foreach($n in 16,20,24,32,40,48,64,96,128,256) {
  $b=[Drawing.Bitmap]::new($n,$n,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g=[Drawing.Graphics]::FromImage($b)
  $shape=[Drawing.Drawing2D.GraphicsPath]::new()
  $navy=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(19,36,53))
  $stroke=[Drawing.Pen]::new([Drawing.Color]::FromArgb(120,236,202),8.8)
  $nodes=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(185,255,233))
  $buf=[IO.MemoryStream]::new()
  try{
    $g.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.ScaleTransform($n/100.0,$n/100.0)
    $shape.AddArc(2,2,38,38,180,90)
    $shape.AddArc(60,2,38,38,270,90)
    $shape.AddArc(60,60,38,38,0,90)
    $shape.AddArc(2,60,38,38,90,90)
    $shape.CloseFigure()
    $g.FillPath($navy,$shape)
    $stroke.LineJoin=[Drawing.Drawing2D.LineJoin]::Round
    $points=[Drawing.PointF[]]@([Drawing.PointF]::new(50,22),[Drawing.PointF]::new(79,74),[Drawing.PointF]::new(21,74))
    $g.DrawPolygon($stroke,$points)
    foreach($p in $points){$g.FillEllipse($nodes,($p.X-7),($p.Y-7),14,14)}
    $b.Save($buf,[Drawing.Imaging.ImageFormat]::Png)
    [PSCustomObject]@{Size=($n%256);Bytes=$buf.ToArray()}
  }finally{$buf.Dispose();$shape.Dispose();$stroke.Dispose();$nodes.Dispose();$navy.Dispose();$g.Dispose();$b.Dispose()}
}
$out=Join-Path (Split-Path -Parent $PSScriptRoot) 'CodexTeam.ico'
$stream=[IO.File]::Open($out,[IO.FileMode]::Create)
$writer=[IO.BinaryWriter]::new($stream)
try{
  $writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]$frames.Count)
  $offset=6+$frames.Count*16
  foreach($frame in $frames){
    $writer.Write([byte]$frame.Size);$writer.Write([byte]$frame.Size);$writer.Write([uint16]0)
    $writer.Write([uint16]1);$writer.Write([uint16]32)
    $writer.Write([uint32]$frame.Bytes.Length);$writer.Write([uint32]$offset)
    $offset+=$frame.Bytes.Length
  }
  foreach($frame in $frames){$writer.Write([byte[]]$frame.Bytes)}
}finally{$writer.Dispose();$stream.Dispose()}
