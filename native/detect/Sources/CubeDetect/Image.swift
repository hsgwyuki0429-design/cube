// 検出に渡す画像。検出は明るさ max(R, G, B) の面を 1 回作り（fillMax）、あとはマーカーの候補のマスの点だけ色を読む（rgb）
public struct Region: Equatable {
    public var x: Int
    public var y: Int
    public var w: Int
    public var h: Int
    public init(x: Int, y: Int, w: Int, h: Int) {
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }
}

public protocol PixelImage {
    var width: Int { get }
    var height: Int { get }
    /// fillMax の明るさに青も入れるか（既定 true）。入れないと、青い本体が暗く、白が明るいまま写る（枠なしのシールを探す・覚える所が使う）
    var blue: Bool { get set }
    /// 切り出し region の明るさ max(R, G, B) を dst（行の幅 vs。region.w より右は 0）に書く
    func fillMax(_ dst: UnsafeMutablePointer<UInt8>, vs: Int, region: Region)
    /// 画素 (x, y) の色（範囲の中であること）
    func rgb(_ x: Int, _ y: Int) -> (r: Int, g: Int, b: Int)
    /// 切り出し region を縦横半分に縮めて RGBA で dst に書く（2×2 の画素の平均。src/aruco/detect.ts の halveRegionInto）
    func halve(into dst: UnsafeMutablePointer<UInt8>, region: Region)
}

/// 1 画素 4 バイトの画像（RGBA・BGRA。行の幅 rowBytes）。data は使う間ずっと有効であること
public struct PackedImage: PixelImage {
    public let width: Int
    public let height: Int
    public let data: UnsafePointer<UInt8>
    public let rowBytes: Int
    let ro: Int
    let go: Int
    let bo: Int
    public var blue = true
    /// bgra: カメラの kCVPixelFormatType_32BGRA
    public init(data: UnsafePointer<UInt8>, width: Int, height: Int, rowBytes: Int, bgra: Bool = false) {
        self.data = data
        self.width = width
        self.height = height
        self.rowBytes = rowBytes
        ro = bgra ? 2 : 0
        go = 1
        bo = bgra ? 0 : 2
    }

    public func fillMax(_ dst: UnsafeMutablePointer<UInt8>, vs: Int, region r: Region) {
        for y in 0..<r.h {
            var s = data + (r.y + y) * rowBytes + r.x * 4
            let o = dst + y * vs
            for x in 0..<r.w {
                let R = s[ro], G = s[go], B = blue ? s[bo] : 0
                o[x] = R > G ? (R > B ? R : B) : (G > B ? G : B)
                s += 4
            }
            if vs > r.w { (o + r.w).update(repeating: 0, count: vs - r.w) }
        }
    }

    @inline(__always) public func rgb(_ x: Int, _ y: Int) -> (r: Int, g: Int, b: Int) {
        let p = data + y * rowBytes + x * 4
        return (Int(p[ro]), Int(p[go]), Int(p[bo]))
    }

    public func halve(into dst: UnsafeMutablePointer<UInt8>, region r: Region) {
        let w = r.w >> 1, h = r.h >> 1
        let order = [ro, go, bo, 3]
        for y in 0..<h {
            var a = data + (r.y + 2 * y) * rowBytes + r.x * 4
            var o = dst + y * w * 4
            for _ in 0..<w {
                for c in 0..<4 {
                    let k = order[c]
                    o[c] = UInt8((Int(a[k]) + Int(a[4 + k]) + Int(a[rowBytes + k]) + Int(a[rowBytes + 4 + k]) + 2) >> 2)
                }
                a += 8
                o += 4
            }
        }
    }
}

/// カメラの YUV 4:2:0（2 面: 明るさ Y と、2×2 画素に 1 つの CbCr。kCVPixelFormatType_420YpCbCr8BiPlanarFullRange）。
/// 色は BT.709 のフルレンジで RGB にする。max(R, G, B) は、2×2 画素ごとに色の分の足し分の最大を 1 回求めて Y に足す
public struct YUVImage: PixelImage {
    public let width: Int
    public let height: Int
    public let y: UnsafePointer<UInt8>
    public let yRow: Int
    public let uv: UnsafePointer<UInt8>
    public let uvRow: Int
    /// 青い本体に黒い枠をじかに貼ったシール（外にふちがない）: 青は明るさでは黒とほぼ同じに写るので、青みを足した明るさ
    /// B + (B − R) / 2 + blueLift も max に入れる。blueLift は印刷の黒がちょうど元の明るさになる足し分（LiveDetector が読めたマーカーの黒から決める）。
    /// 青みのない所（ほかの面・黒）は元の max のまま。既定（off）は入れない
    public var blueLift = YUVImage.off
    public var blue = true
    public static let off = -10_000
    public init(y: UnsafePointer<UInt8>, yRow: Int, uv: UnsafePointer<UInt8>, uvRow: Int, width: Int, height: Int) {
        self.y = y
        self.yRow = yRow
        self.uv = uv
        self.uvRow = uvRow
        self.width = width
        self.height = height
    }

    // 1.5748・0.1873・0.4681・1.8556 を 1024 倍した整数
    @inline(__always) static func offsets(_ cb: Int, _ cr: Int) -> (r: Int, g: Int, b: Int) {
        let u = cb - 128, v = cr - 128
        return ((1613 * v) >> 10, (-192 * u - 479 * v) >> 10, (1900 * u) >> 10)
    }

    public func fillMax(_ dst: UnsafeMutablePointer<UInt8>, vs: Int, region r: Region) {
        // 切り出しの左端が奇数でも、色は画素 x の (x >> 1) を使う。足し分は 2 行に 1 回、画素ごとに並べておき、行のループはコンパイラに
        // 16 画素ずつの計算（NEON・SSE）にさせる
        let c0 = r.x >> 1
        let nc = ((r.x + r.w - 1) >> 1) - c0 + 1
        let skip = r.x & 1
        let lift = Int32(blueLift), useBlue = blue
        withUnsafeTemporaryAllocation(of: Int16.self, capacity: nc * 2) { ab in
            let add = ab.baseAddress!
            for row in 0..<r.h {
                let yy = r.y + row
                let o = dst + row * vs
                if row == 0 || yy & 1 == 0 {
                    let us = uv + (yy >> 1) * uvRow + c0 * 2
                    for c in 0..<nc {
                        let u = Int32(us[c * 2]) &- 128, v = Int32(us[c * 2 + 1]) &- 128
                        let R = (1613 &* v) &>> 10, G = (-192 &* u &- 479 &* v) &>> 10, B = (1900 &* u) &>> 10
                        let m = Int16(truncatingIfNeeded: useBlue ? max(max(R, B &+ ((B &- R) &>> 1) &+ lift), max(G, B)) : max(R, G))
                        add[c * 2] = m
                        add[c * 2 + 1] = m
                    }
                }
                let ys = y + yy * yRow + r.x
                let ad = add + skip
                for x in 0..<r.w {
                    let v = Int16(ys[x]) &+ ad[x]
                    o[x] = UInt8(truncatingIfNeeded: min(255, max(0, v)))
                }
                if vs > r.w { (o + r.w).update(repeating: 0, count: vs - r.w) }
            }
        }
    }

    @inline(__always) public func rgb(_ x: Int, _ yy: Int) -> (r: Int, g: Int, b: Int) {
        let l = Int(y[yy * yRow + x])
        let p = uv + (yy >> 1) * uvRow + (x >> 1) * 2
        let d = YUVImage.offsets(Int(p[0]), Int(p[1]))
        @inline(__always) func clamp(_ v: Int) -> Int { v < 0 ? 0 : (v > 255 ? 255 : v) }
        return (clamp(l + d.r), clamp(l + d.g), clamp(l + max(d.b, d.b + ((d.b - d.r) >> 1) + blueLift)))
    }

    public func halve(into dst: UnsafeMutablePointer<UInt8>, region r: Region) {
        let w = r.w >> 1, h = r.h >> 1
        @inline(__always) func clamp(_ v: Int) -> UInt8 { UInt8(v < 0 ? 0 : (v > 255 ? 255 : v)) }
        for yy in 0..<h {
            let sy = r.y + 2 * yy
            let a = y + sy * yRow
            let b = a + yRow
            let us = uv + (sy >> 1) * uvRow
            var o = dst + yy * w * 4
            for xx in 0..<w {
                let sx = r.x + 2 * xx
                let l = (Int(a[sx]) + Int(a[sx + 1]) + Int(b[sx]) + Int(b[sx + 1]) + 2) >> 2
                let d = YUVImage.offsets(Int(us[(sx >> 1) * 2]), Int(us[(sx >> 1) * 2 + 1]))
                o[0] = clamp(l + d.r)
                o[1] = clamp(l + d.g)
                o[2] = clamp(l + d.b)
                o[3] = 255
                o += 4
            }
        }
    }
}
