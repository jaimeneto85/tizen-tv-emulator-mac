import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16, 32, 128, 256, 512] {
    for scale in 1...2 {
        let pixels = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let factor = CGFloat(pixels) / 1024
        NSGraphicsContext.current!.cgContext.scaleBy(x: factor, y: factor)
        let tile = NSBezierPath(roundedRect: NSRect(x: 82, y: 82, width: 860, height: 860), xRadius: 195, yRadius: 195)
        let navy = NSColor(srgbRed: 0.04, green: 0.09, blue: 0.17, alpha: 1)
        let mint = NSColor(srgbRed: 0.37, green: 0.99, blue: 0.8, alpha: 1)
        NSGradient(starting: navy, ending: NSColor(srgbRed: 0.12, green: 0.27, blue: 0.42, alpha: 1))!.draw(in: tile, angle: 74)
        mint.setStroke()
        let screen = NSBezierPath(roundedRect: NSRect(x: 217, y: 344, width: 590, height: 392), xRadius: 56, yRadius: 56)
        screen.lineWidth = 55
        screen.stroke()
        mint.setFill()
        NSBezierPath(roundedRect: NSRect(x: 358, y: 212, width: 308, height: 48), xRadius: 24, yRadius: 24).fill()
        let play = NSBezierPath()
        play.move(to: NSPoint(x: 456, y: 458))
        play.line(to: NSPoint(x: 588, y: 540))
        play.line(to: NSPoint(x: 456, y: 622))
        play.close()
        play.lineWidth = 26
        play.lineJoinStyle = .round
        play.fill()
        play.stroke()
        NSGraphicsContext.current = nil
        let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
    }
}
