// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PgrokDesktop",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .executable(name: "PgrokDesktop", targets: ["PgrokDesktop"]),
    ],
    targets: [
        .executableTarget(
            name: "PgrokDesktop",
            path: "Sources/PgrokDesktop"
        ),
    ]
)
