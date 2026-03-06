import AppKit
import Foundation

@MainActor
final class AppModel: ObservableObject {
    @Published var config = EditableConfig()
    @Published var state = DashboardState()
    @Published var subdomain = "myapp"
    @Published var localPort = "3000"
    @Published var webhookMode = false
    @Published var backendStatus = "Starting backend..."
    @Published var errorMessage: String?
    @Published var isBusy = false

    private lazy var backend = BackendController { [weak self] line in
        self?.appendDaemonLog(line)
    }
    private var api: APIClient?
    private var pollingTask: Task<Void, Never>?

    func bootstrap() async {
        do {
            backendStatus = "Starting backend..."
            let baseURL = try await backend.start()
            api = APIClient(baseURL: baseURL)
            backendStatus = "Backend online"
            try await refreshConfig()
            try await refreshState()
            startPolling()
        } catch {
            backendStatus = "Backend unavailable"
            errorMessage = error.localizedDescription
        }
    }

    func shutdown() {
        pollingTask?.cancel()
        backend.stop()
    }

    func saveConfig() async {
        guard let api else { return }
        isBusy = true
        defer { isBusy = false }

        do {
            config.host = config.host.trimmingCharacters(in: .whitespacesAndNewlines)
            config.domain = config.domain.trimmingCharacters(in: .whitespacesAndNewlines)
            config.user = config.user.trimmingCharacters(in: .whitespacesAndNewlines)
            config.sshKey = config.sshKey.trimmingCharacters(in: .whitespacesAndNewlines)
            config.targetHost = config.targetHost.trimmingCharacters(in: .whitespacesAndNewlines)
            config = try await api.saveConfig(config)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func startTunnel() async {
        guard let api else { return }
        guard let parsedPort = Int(localPort) else {
            errorMessage = "Local port must be numeric."
            return
        }

        isBusy = true
        defer { isBusy = false }

        do {
            let response = try await api.startTunnel(
                StartTunnelRequest(
                    subdomain: subdomain.trimmingCharacters(in: .whitespacesAndNewlines),
                    localPort: parsedPort,
                    webhookMode: webhookMode
                )
            )
            if !response.ok {
                errorMessage = response.error ?? "Failed to start tunnel."
            }
            try await refreshState()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func stopTunnel() async {
        guard let api else { return }
        isBusy = true
        defer { isBusy = false }

        do {
            let response = try await api.stopTunnel()
            if !response.ok {
                errorMessage = response.error ?? "Failed to stop tunnel."
            }
            try await refreshState()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func browseSSHKey() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canCreateDirectories = false
        panel.directoryURL = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".ssh")
        if panel.runModal() == .OK, let url = panel.url {
            config.sshKey = url.path
        }
    }

    private func refreshConfig() async throws {
        guard let api else { return }
        config = try await api.config()
    }

    private func refreshState() async throws {
        guard let api else { return }
        state = try await api.state()
        if let sub = state.session.subdomain {
            subdomain = sub
        }
        if let local = state.session.localPort {
            localPort = String(local)
        }
        webhookMode = state.session.webhookMode
    }

    private func startPolling() {
        pollingTask?.cancel()
        pollingTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await self?.refreshState()
                } catch {
                    await MainActor.run {
                        self?.errorMessage = error.localizedDescription
                    }
                }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private func appendDaemonLog(_ line: String) {
        state.tunnelLogs.insert("[\(Self.timestamp())] \(line)", at: 0)
        if state.tunnelLogs.count > 200 {
            state.tunnelLogs = Array(state.tunnelLogs.prefix(200))
        }
    }

    private static func timestamp() -> String {
        ISO8601DateFormatter().string(from: Date())
    }
}
