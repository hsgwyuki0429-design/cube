// JS（V8）の Math.sin・Math.cos・Math.acos と 1 ビットまで同じ値を出す（V8 の src/base/ieee754.cc = fdlibm 5.3 の移植）。
// iOS・Linux の libm はまれに 1 ビット違う値を出し、キューブ当てはめの答えがフレームのつながりでずれていくので、当てはめはこれを使う。
// 引数の小さい範囲（|x| ≤ 2^19·π/2）だけ移した。それより大きい角度は libm に任せる（当てはめでは出ない）
#if os(WASI)
import WASILibc
#else
import Foundation
#endif

// 型の中の sin・cos と名前が重なるので、libm の方を別の名前で
private func libmSin(_ x: Double) -> Double { sin(x) }
private func libmCos(_ x: Double) -> Double { cos(x) }

enum FdLibm {
    @inline(__always) private static func hi(_ x: Double) -> Int32 { Int32(truncatingIfNeeded: x.bitPattern >> 32) }
    @inline(__always) private static func withHi(_ hi: Int32, lo: UInt32) -> Double { Double(bitPattern: (UInt64(UInt32(bitPattern: hi)) << 32) | UInt64(lo)) }

    private static let S1 = -1.66666666666666324348e-01
    private static let S2 = 8.33333333332248946124e-03
    private static let S3 = -1.98412698298579493134e-04
    private static let S4 = 2.75573137070700676789e-06
    private static let S5 = -2.50507602534068634195e-08
    private static let S6 = 1.58969099521155010221e-10

    @inline(__always) static func kernelSin(_ x: Double, _ y: Double, _ iy: Int) -> Double {
        let ix = hi(x) & 0x7fff_ffff
        if ix < 0x3e40_0000 { return x } // |x| < 2^-27
        let z = x * x
        let v = z * x
        let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)))
        if iy == 0 { return x + v * (S1 + z * r) }
        return x - ((z * (0.5 * y - v * r) - y) - v * S1)
    }

    private static let C1 = 4.16666666666666019037e-02
    private static let C2 = -1.38888888888741095749e-03
    private static let C3 = 2.48015872894767294178e-05
    private static let C4 = -2.75573143513906633035e-07
    private static let C5 = 2.08757232129817482790e-09
    private static let C6 = -1.13596475577881948265e-11

    @inline(__always) static func kernelCos(_ x: Double, _ y: Double) -> Double {
        let ix = hi(x) & 0x7fff_ffff
        if ix < 0x3e40_0000 { return 1 }
        let z = x * x
        let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))))
        if ix < 0x3fd3_3333 { return 1 - (0.5 * z - (z * r - x * y)) }
        let qx: Double = ix > 0x3fe9_0000 ? 0.28125 : withHi(ix - 0x0020_0000, lo: 0)
        let iz = 0.5 * z - qx
        let a = 1 - qx
        return a - (iz - (z * r - x * y))
    }

    private static let NPIO2_HW: [Int32] = [
        0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C, 0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C,
        0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A, 0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C,
        0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB, 0x404858EB, 0x404921FB,
    ]
    private static let invpio2 = 6.36619772367581382433e-01
    private static let pio2_1 = 1.57079632673412561417e+00
    private static let pio2_1t = 6.07710050650619224932e-11
    private static let pio2_2 = 6.07710050630396597660e-11
    private static let pio2_2t = 2.02226624879595063154e-21
    private static let pio2_3 = 2.02226624871116645580e-21
    private static let pio2_3t = 8.47842766036889956997e-32

    /// x を n·π/2 + (y0 + y1) に分ける。大きすぎる x は nil
    @inline(__always) static func remPio2(_ x: Double) -> (n: Int32, y0: Double, y1: Double)? {
        let hx = hi(x)
        let ix = hx & 0x7fff_ffff
        if ix <= 0x3fe9_21fb { return (0, x, 0) }
        if ix < 0x4002_d97c {
            if hx > 0 {
                var z = x - pio2_1
                if ix != 0x3ff9_21fb {
                    let y0 = z - pio2_1t
                    return (1, y0, (z - y0) - pio2_1t)
                }
                z -= pio2_2
                let y0 = z - pio2_2t
                return (1, y0, (z - y0) - pio2_2t)
            }
            var z = x + pio2_1
            if ix != 0x3ff9_21fb {
                let y0 = z + pio2_1t
                return (-1, y0, (z - y0) + pio2_1t)
            }
            z += pio2_2
            let y0 = z + pio2_2t
            return (-1, y0, (z - y0) + pio2_2t)
        }
        if ix > 0x4139_21fb { return nil }
        var t = abs(x)
        let n = Int32(t * invpio2 + 0.5)
        let fn = Double(n)
        var r = t - fn * pio2_1
        var w = fn * pio2_1t
        var y0: Double
        if n < 32 && ix != NPIO2_HW[Int(n) - 1] {
            y0 = r - w
        } else {
            let j = ix >> 20
            y0 = r - w
            var i = j - ((hi(y0) >> 20) & 0x7ff)
            if i > 16 {
                t = r
                w = fn * pio2_2
                r = t - w
                w = fn * pio2_2t - ((t - r) - w)
                y0 = r - w
                i = j - ((hi(y0) >> 20) & 0x7ff)
                if i > 49 {
                    t = r
                    w = fn * pio2_3
                    r = t - w
                    w = fn * pio2_3t - ((t - r) - w)
                    y0 = r - w
                }
            }
        }
        let y1 = (r - y0) - w
        if hx < 0 { return (-n, -y0, -y1) }
        return (n, y0, y1)
    }

    static func sin(_ x: Double) -> Double {
        let ix = hi(x) & 0x7fff_ffff
        if ix <= 0x3fe9_21fb { return kernelSin(x, 0, 0) }
        if ix >= 0x7ff0_0000 { return x - x }
        guard let (n, y0, y1) = remPio2(x) else { return libmSin(x) }
        switch n & 3 {
        case 0: return kernelSin(y0, y1, 1)
        case 1: return kernelCos(y0, y1)
        case 2: return -kernelSin(y0, y1, 1)
        default: return -kernelCos(y0, y1)
        }
    }

    static func cos(_ x: Double) -> Double {
        let ix = hi(x) & 0x7fff_ffff
        if ix <= 0x3fe9_21fb { return kernelCos(x, 0) }
        if ix >= 0x7ff0_0000 { return x - x }
        guard let (n, y0, y1) = remPio2(x) else { return libmCos(x) }
        switch n & 3 {
        case 0: return kernelCos(y0, y1)
        case 1: return -kernelSin(y0, y1, 1)
        case 2: return -kernelCos(y0, y1)
        default: return kernelSin(y0, y1, 1)
        }
    }

    private static let pi = 3.14159265358979311600e+00
    private static let pio2_hi = 1.57079632679489655800e+00
    private static let pio2_lo = 6.12323399573676603587e-17
    private static let pS0 = 1.66666666666666657415e-01
    private static let pS1 = -3.25565818622400915405e-01
    private static let pS2 = 2.01212532134862925881e-01
    private static let pS3 = -4.00555345006794114027e-02
    private static let pS4 = 7.91534994289814532176e-04
    private static let pS5 = 3.47933107596021167570e-05
    private static let qS1 = -2.40339491173441421878e+00
    private static let qS2 = 2.02094576023350569471e+00
    private static let qS3 = -6.88283971605453293030e-01
    private static let qS4 = 7.70381505559019352791e-02

    static func acos(_ x: Double) -> Double {
        let hx = hi(x)
        let ix = hx & 0x7fff_ffff
        if ix >= 0x3ff0_0000 {
            if ((ix - 0x3ff0_0000) | Int32(bitPattern: UInt32(truncatingIfNeeded: x.bitPattern))) == 0 {
                return hx > 0 ? 0.0 : pi + 2.0 * pio2_lo
            }
            return (x - x) / (x - x)
        }
        if ix < 0x3fe0_0000 {
            if ix <= 0x3c60_0000 { return pio2_hi + pio2_lo }
            let z = x * x
            let p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))))
            let q = 1 + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)))
            let r = p / q
            return pio2_hi - (x - (pio2_lo - x * r))
        } else if hx < 0 {
            let z = (1 + x) * 0.5
            let p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))))
            let q = 1 + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)))
            let s = z.squareRoot()
            let r = p / q
            let w = r * s - pio2_lo
            return pi - 2.0 * (s + w)
        } else {
            let z = (1 - x) * 0.5
            let s = z.squareRoot()
            let df = Double(bitPattern: s.bitPattern & 0xffff_ffff_0000_0000)
            let c = (z - df * df) / (s + df)
            let p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))))
            let q = 1 + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)))
            let r = p / q
            let w = r * s + c
            return 2.0 * (df + w)
        }
    }
}
