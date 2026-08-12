// icon-prep — turn opaque, framed source art into a proper macOS icon.
//
// The Courrier source art is an OPAQUE square: a near-black outer frame around a
// slightly-lighter dark squircle containing a white glyph. Shipped as-is it renders
// as a hard-cornered black box in the Dock and in Mailspring's preferences toolbar.
//
// WHY THE MASK IS GEOMETRIC, NOT COLOUR-BASED
// A flood fill / colour threshold cannot separate frame from art here. Measured on
// the real assets: the frame is luma ~10-13, while the squircle's own drop-shadow
// band along its bottom edge is only ~18-26 — a gap of ~8 — and there are pure-black
// (0) pixels *inside* the art under the glyph. Any tolerance wide enough to clear the
// frame also chews away the bottom of the squircle. So we instead locate the squircle's
// bounding box by scanning the four mid-lines (where contrast IS unambiguous, e.g.
// 12 -> 45) and then rasterise a superellipse mask over that box with supersampled
// antialiasing. The art's own shape is never inferred from colour.
//
// Usage:
//   icon-prep <src> <dst.png> [--size N] [--content-ratio F] [--corner-exponent F]
//                             [--edge-delta N]
//   icon-prep --inspect <file>        -> JSON pixel/alpha report (used by tests)
import Foundation
import AppKit

func fail(_ msg: String) -> Never { FileHandle.standardError.write((msg + "\n").data(using: .utf8)!); exit(1) }

/// Decode into a predictable 8-bit straight-alpha RGBA buffer.
func loadRGBA(_ p: String) -> NSBitmapImageRep {
    guard FileManager.default.fileExists(atPath: p) else { fail("icon-prep: no such file: \(p)") }
    guard let img = NSImage(contentsOfFile: p), let tiff = img.tiffRepresentation,
          let src = NSBitmapImageRep(data: tiff) else { fail("icon-prep: cannot decode: \(p)") }
    let w = src.pixelsWide, h = src.pixelsHigh
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
                                     bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                     isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: w * 4, bitsPerPixel: 32) else { fail("icon-prep: alloc failed") }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    src.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
    NSGraphicsContext.restoreGraphicsState()
    return rep
}

func newRGBA(_ w: Int, _ h: Int) -> NSBitmapImageRep {
    guard let r = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
                                   bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                   isPlanar: false, colorSpaceName: .deviceRGB,
                                   bytesPerRow: w * 4, bitsPerPixel: 32) else { fail("icon-prep: alloc failed") }
    return r
}

// ── inspect ────────────────────────────────────────────────────────────────────
if CommandLine.arguments.count >= 3 && CommandLine.arguments[1] == "--inspect" {
    let path = CommandLine.arguments[2]
    let rep = loadRGBA(path)
    let w = rep.pixelsWide, h = rep.pixelsHigh
    guard let buf = rep.bitmapData else { fail("icon-prep: no bitmap data") }
    func at(_ x: Int, _ y: Int) -> (Int, Int, Int, Int) {
        let o = y * rep.bytesPerRow + x * 4
        return (Int(buf[o]), Int(buf[o+1]), Int(buf[o+2]), Int(buf[o+3]))
    }
    // hasAlpha describes the ORIGINAL file, not our normalised buffer.
    let origHasAlpha = NSImage(contentsOfFile: path).flatMap { $0.tiffRepresentation }
        .flatMap { NSBitmapImageRep(data: $0) }?.hasAlpha ?? false
    var opaque = 0, partial = 0
    for y in 0..<h { for x in 0..<w {
        let a = at(x, y).3
        if a > 8 { opaque += 1 }
        if a > 8 && a < 247 { partial += 1 }
    } }
    func j(_ p: (Int, Int, Int, Int)) -> String { "{\"r\":\(p.0),\"g\":\(p.1),\"b\":\(p.2),\"a\":\(p.3)}" }
    let corners = [at(0, 0), at(w-1, 0), at(0, h-1), at(w-1, h-1)].map(j).joined(separator: ",")
    // Probe just inside each edge of the content area, at 15%/85% along the mid-lines.
    let probes = ["top": at(w/2, h*15/100), "bottom": at(w/2, h*85/100),
                  "left": at(w*15/100, h/2), "right": at(w*85/100, h/2)]
    let probeJSON = probes.map { "\"\($0.key)\":\($0.value.3)" }.sorted().joined(separator: ",")
    print("{\"width\":\(w),\"height\":\(h),\"hasAlpha\":\(origHasAlpha)," +
          "\"corners\":[\(corners)],\"center\":\(j(at(w/2, h/2)))," +
          "\"edgeProbes\":{\(probeJSON)},\"partialAlphaCount\":\(partial)," +
          "\"opaqueFraction\":\(String(format: "%.4f", Double(opaque) / Double(w * h)))}")
    exit(0)
}

// ── args ───────────────────────────────────────────────────────────────────────
var args = Array(CommandLine.arguments.dropFirst())
func opt(_ name: String, _ def: Double) -> Double {
    guard let i = args.firstIndex(of: name), i + 1 < args.count, let v = Double(args[i+1]) else { return def }
    args.removeSubrange(i...(i+1)); return v
}
let outSize = Int(opt("--size", 1024))
let contentRatio = opt("--content-ratio", 0.82)
// n in |x/a|^n + |y/b|^n = 1. n=2 is an ellipse, n->inf a rectangle; ~5 reads as
// Apple's continuous-corner squircle at icon sizes.
let cornerExponent = opt("--corner-exponent", 5.0)
// Minimum luma jump that marks the frame -> art boundary on a mid-line scan.
let edgeDelta = Int(opt("--edge-delta", 12))
guard args.count >= 2 else { fail("usage: icon-prep <src> <dst.png> [--size N] [--content-ratio F] [--corner-exponent F] [--edge-delta N]") }
let srcPath = args[0], dstPath = args[1]

let rep = loadRGBA(srcPath)
let w = rep.pixelsWide, h = rep.pixelsHigh
guard let buf = rep.bitmapData else { fail("icon-prep: no bitmap data") }
func luma(_ x: Int, _ y: Int) -> Int {
    let o = y * rep.bytesPerRow + x * 4
    return (Int(buf[o]) * 299 + Int(buf[o+1]) * 587 + Int(buf[o+2]) * 114) / 1000
}

// ── locate the squircle's bounding box via mid-line scans ──────────────────────
// Mid-lines cross the squircle at its widest, so the first sustained jump away
// from the frame colour is its edge. "Sustained" (a run of `run` px) rejects noise
// and JPEG/TIFF ringing.
let frameLuma = (luma(0, 0) + luma(w-1, 0) + luma(0, h-1) + luma(w-1, h-1)) / 4
let run = max(3, min(w, h) / 200)
func scan(_ steps: Int, _ pick: (Int) -> (Int, Int)) -> Int {
    var i = 0
    while i < steps - run {
        var ok = true
        for k in 0..<run {
            let (x, y) = pick(i + k)
            if abs(luma(x, y) - frameLuma) < edgeDelta { ok = false; break }
        }
        if ok { return i }
        i += 1
    }
    return 0
}
let insets = [
    scan(h / 2) { (w / 2, $0) },            // top
    scan(h / 2) { (w / 2, h - 1 - $0) },    // bottom
    scan(w / 2) { ($0, h / 2) },            // left
    scan(w / 2) { (w - 1 - $0, h / 2) },    // right
]
// Icon art is a centred square inside a square canvas, but an individual scan can
// be unreliable: on the storage asset the squircle's bottom edge differs from the
// frame by only ~8 luma, so that scan overshoots into the glyph (measured: it
// reported 410 where the true inset is ~199). Take the MEDIAN of the four scans —
// robust to one bad reading — and force a centred square box. --inset overrides.
let sorted = insets.sorted()
let medianInset = (sorted[1] + sorted[2]) / 2
let inset = Int(opt("--inset", Double(medianInset)))
let side = min(w, h) - 2 * inset
guard side > 8 else { fail("icon-prep: could not locate icon art (inset \(inset) of \(w)x\(h)); try --edge-delta or --inset") }
let spread = sorted[3] - sorted[0]
if spread > min(w, h) / 20 {
    FileHandle.standardError.write("icon-prep: note — inset scans disagreed \(insets), using median \(medianInset)\n".data(using: .utf8)!)
}

let bw = side, bh = side
let bx = (w - side) / 2, by = (h - side) / 2

// ── rasterise the superellipse mask over that bbox, supersampled ───────────────
let masked = newRGBA(bw, bh)
guard let mbuf = masked.bitmapData else { fail("icon-prep: mask alloc failed") }
let ss = 4                                    // 4x4 samples per pixel
let a = Double(bw) / 2.0, b = Double(bh) / 2.0
for y in 0..<bh {
    for x in 0..<bw {
        var covered = 0
        for sy in 0..<ss {
            for sx in 0..<ss {
                let px = (Double(x) + (Double(sx) + 0.5) / Double(ss)) - a
                let py = (Double(y) + (Double(sy) + 0.5) / Double(ss)) - b
                let v = pow(abs(px) / a, cornerExponent) + pow(abs(py) / b, cornerExponent)
                if v <= 1.0 { covered += 1 }
            }
        }
        let s = (y + by) * rep.bytesPerRow + (x + bx) * 4
        let d = y * masked.bytesPerRow + x * 4
        mbuf[d]   = buf[s]
        mbuf[d+1] = buf[s+1]
        mbuf[d+2] = buf[s+2]
        mbuf[d+3] = UInt8(255 * covered / (ss * ss))
    }
}

// ── re-pad so the art fills `contentRatio` of a square canvas ─────────────────
let outRep = newRGBA(outSize, outSize)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: outRep)
NSGraphicsContext.current?.imageInterpolation = .high
let target = Double(outSize) * contentRatio
let scale = min(target / Double(bw), target / Double(bh))
let dw = Double(bw) * scale, dh = Double(bh) * scale
masked.draw(in: NSRect(x: (Double(outSize) - dw) / 2, y: (Double(outSize) - dh) / 2, width: dw, height: dh))
NSGraphicsContext.restoreGraphicsState()

guard let png = outRep.representation(using: .png, properties: [:]) else { fail("icon-prep: png encode failed") }
do { try png.write(to: URL(fileURLWithPath: dstPath)) } catch { fail("icon-prep: write failed: \(error)") }
FileHandle.standardError.write("icon-prep: \(srcPath) -> \(dstPath) (\(outSize)px, ratio \(contentRatio), art bbox \(bw)x\(bh) at \(bx),\(by) in \(w)x\(h))\n".data(using: .utf8)!)
