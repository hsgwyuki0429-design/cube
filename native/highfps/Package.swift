// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CubevisionHighfps",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "CubevisionHighfps", targets: ["HighFpsPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0"),
        .package(path: "../detect"),
    ],
    targets: [
        .target(
            name: "HighFpsPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "CubeDetect", package: "detect"),
            ],
            path: "ios/Sources/HighFpsPlugin")
    ]
)
