// swift-tools-version: 5.9
// マーカーの検出（src/aruco/quadDetect.ts を Swift に移したもの）。ネイティブ版のプラグイン（native/highfps）が使う。
// Linux・Mac で swift test（JS と同じ結果か: tests/debug/nativeDetect.debug.test.ts の書き出した画像で）・swift run -c release cubedetect-bench（時間）・cubelattice-run（書き出しの読みを今の当てはめで読み直す）
import PackageDescription

let package = Package(
    name: "CubeDetect",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [
        .library(name: "CubeDetect", targets: ["CubeDetect"])
    ],
    targets: [
        .target(name: "CubeDetect"),
        .executableTarget(name: "cubedetect-bench", dependencies: ["CubeDetect"]),
        .executableTarget(name: "cubelattice-run", dependencies: ["CubeDetect"]),
        .testTarget(name: "CubeDetectTests", dependencies: ["CubeDetect"]),
    ]
)
