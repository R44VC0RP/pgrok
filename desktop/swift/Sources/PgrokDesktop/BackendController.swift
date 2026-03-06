import Foundation

@MainActor
final class BackendController {
    private(set) var port: Int = 4060
    private var process: Process?
    private let logHandler: @Sendable @MainActor (String) -> Void

    init(logHandler: @escaping @Sendable @MainActor (String) -> Void) {
        self.logHandler = logHandler
    }

    func start() async throws -> URL {
        let baseURL = URL(string: "http://127.0.0.1:\(port)")!
        let client = APIClient(baseURL: baseURL)
        if await client.pingHealth() {
            return baseURL
        }

        let launch = try resolveLaunchPlan()
        let process = Process()
        process.executableURL = launch.executable
        process.arguments = launch.arguments
        process.environment = launch.environment

        let stdout = Pipe()
        let stderr = Pipe()
        process.standardOutput = stdout
        process.standardError = stderr

        let logHandler = self.logHandler
        let appendChunk: @Sendable (Data) -> Void = { data in
            let lines = decodeLogLines(from: data)
            guard !lines.isEmpty else { return }
            Task { @MainActor in
                for line in lines {
                    logHandler("[daemon] \(line)")
                }
            }
        }

        stdout.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            guard !data.isEmpty else { return }
            appendChunk(data)
        }
        stderr.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            guard !data.isEmpty else { return }
            appendChunk(data)
        }

        try process.run()
        self.process = process

        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            if await client.pingHealth() {
                logHandler("[daemon] listening on \(baseURL.absoluteString)")
                return baseURL
            }
            try? await Task.sleep(for: .milliseconds(250))
        }

        throw NSError(
            domain: "PgrokDesktop",
            code: -1,
            userInfo: [NSLocalizedDescriptionKey: "Timed out waiting for the local daemon to start."]
        )
    }

    func stop() {
        guard let process else { return }
        process.terminate()
        self.process = nil
    }

    private func resolveLaunchPlan() throws -> (executable: URL, arguments: [String], environment: [String: String]) {
        let fileManager = FileManager.default

        if let resourceRoot = Bundle.main.resourceURL {
            let bundledDaemon = resourceRoot.appendingPathComponent("backend-venv/bin/pgrok-fastapi")
            if fileManager.isExecutableFile(atPath: bundledDaemon.path) {
                return (
                    executable: bundledDaemon,
                    arguments: ["--host", "127.0.0.1", "--port", "\(port)"],
                    environment: ProcessInfo.processInfo.environment
                )
            }
        }

        let sourceURL = URL(fileURLWithPath: #filePath)
        let swiftRoot = sourceURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fastAPIRoot = swiftRoot.deletingLastPathComponent().appendingPathComponent("fastapi")
        let devDaemon = fastAPIRoot.appendingPathComponent(".venv/bin/pgrok-fastapi")
        if fileManager.isExecutableFile(atPath: devDaemon.path) {
            return (
                executable: devDaemon,
                arguments: ["--host", "127.0.0.1", "--port", "\(port)"],
                environment: ProcessInfo.processInfo.environment
            )
        }

        let sourcePath = fastAPIRoot.appendingPathComponent("src").path
        var environment = ProcessInfo.processInfo.environment
        let existing = environment["PYTHONPATH"].map { "\($0):\(sourcePath)" } ?? sourcePath
        environment["PYTHONPATH"] = existing

        return (
            executable: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["python3", "-m", "pgrok_fastapi", "--host", "127.0.0.1", "--port", "\(port)"],
            environment: environment
        )
    }
}

private func decodeLogLines(from data: Data) -> [String] {
    guard let text = String(data: data, encoding: .utf8) else {
        return []
    }

    return text
        .split(whereSeparator: \.isNewline)
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
}
