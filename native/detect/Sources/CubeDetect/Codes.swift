// unique54 の符号（ID = facelet 番号。ビット r*3+c、1 = 明るい = ステッカーの色）。src/aruco/codes.ts の codesOf("unique54") と同じ
// （tests/nativeDetect.test.ts で照合する）
public let UNIQUE54_CODES: [Int] = [
    60, 106, 142, 187, 46, 57, 43, 105, 45, 126, 207, 237, 175, 222, 231, 215, 111, 125, 141, 27, 63, 71, 189, 113, 197, 92, 39,
    335, 85, 383, 343, 245, 255, 221, 119, 95, 10, 18, 58, 5, 12, 3, 17, 33, 6, 159, 51, 15, 86, 101, 77, 123, 30, 99,
]

/// 枠なし（3×3 の模様だけ）のシールの符号（PatternRead.swift。ID = facelet 番号）。src/aruco/codes.ts の BARE54_CODES と同じ
public let BARE54_CODES: [Int] = [
    238, 113, 170, 340, 206, 277, 238, 426, 118, 118, 149, 220, 284, 343, 171, 173, 85, 433, 227, 277, 398, 149, 106, 426, 209, 171, 344,
    368, 374, 83, 27, 86, 437, 344, 462, 341, 362, 366, 368, 432, 31, 203, 368, 135, 83, 500, 27, 311, 221, 92, 47, 500, 27, 473,
]

/// 3×3 の符号を 90° 回す（src/aruco/codes.ts の rotCode）
func rotCode(_ code: Int, _ n: Int) -> Int {
    var out = 0
    for r in 0..<n {
        for c in 0..<n where (code >> (r * n + c)) & 1 != 0 {
            out |= 1 << (c * n + (n - 1 - r))
        }
    }
    return out
}

/// 5×5 のマス（枠を含む）の明るさ（1 = 明るい）。src/aruco/codes.ts の markerBits
func markerBits(_ code: Int) -> [UInt8] {
    var out = [UInt8](repeating: 0, count: 25)
    for r in 0..<3 {
        for c in 0..<3 { out[(r + 1) * 5 + c + 1] = UInt8((code >> (r * 3 + c)) & 1) }
    }
    return out
}
