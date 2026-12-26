// swift-tools-version: 5.9
// 枠なしのシールの読み（native/detect の PatternFollow.swift など）を、そのまま Web 版で動かすための WebAssembly。作り方は build.sh
import PackageDescription

let package = Package(
    name: "CubeWeb",
    dependencies: [.package(path: "../detect")],
    targets: [
        .executableTarget(
            name: "CubeWeb",
            dependencies: [.product(name: "CubeDetect", package: "detect")],
            linkerSettings: [.unsafeFlags(["-Xclang-linker", "-mexec-model=reactor"])])
    ]
)
