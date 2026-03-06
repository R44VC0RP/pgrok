import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(spacing: 16) {
            header
            ScrollView {
                VStack(spacing: 16) {
                    configCard
                    tunnelCard
                    statusCard
                    logsCard
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
            }
        }
        .frame(minWidth: 980, minHeight: 760)
        .background(Color(nsColor: .windowBackgroundColor))
        .task {
            await model.bootstrap()
        }
        .alert("pgrok", isPresented: Binding(get: {
            model.errorMessage != nil
        }, set: { newValue in
            if !newValue {
                model.errorMessage = nil
            }
        })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.errorMessage ?? "")
        }
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 6) {
                Text("pgrok Desktop")
                    .font(.system(size: 28, weight: .semibold, design: .rounded))
                Text("Native macOS app backed by a local FastAPI daemon.")
                    .foregroundStyle(.secondary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 6) {
                Text(model.backendStatus)
                    .font(.headline)
                Text(statusLabel)
                    .foregroundStyle(statusColor)
            }
        }
        .padding(20)
    }

    private var configCard: some View {
        card(title: "Configuration") {
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 12) {
                GridRow {
                    Text("VPS Host")
                    TextField("your-vps-ip-or-hostname", text: $model.config.host)
                }
                GridRow {
                    Text("Domain")
                    TextField("yourdomain.com", text: $model.config.domain)
                }
                GridRow {
                    Text("SSH User")
                    TextField("pgrok", text: $model.config.user)
                }
                GridRow {
                    Text("SSH Key")
                    HStack {
                        TextField("~/.ssh/id_ed25519", text: $model.config.sshKey)
                        Button("Browse") {
                            model.browseSSHKey()
                        }
                    }
                }
                GridRow {
                    Text("Target Host")
                    TextField("localhost", text: $model.config.targetHost)
                }
            }
            HStack {
                Spacer()
                Button("Save Configuration") {
                    Task { await model.saveConfig() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.isBusy)
            }
        }
    }

    private var tunnelCard: some View {
        card(title: "Tunnel") {
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 12) {
                GridRow {
                    Text("Subdomain")
                    TextField("myapp", text: $model.subdomain)
                }
                GridRow {
                    Text("Local Port")
                    TextField("3000", text: $model.localPort)
                }
                GridRow {
                    Text("Webhook Mode")
                    Toggle("Preserve Host header", isOn: $model.webhookMode)
                        .toggleStyle(.switch)
                }
            }

            HStack {
                Button("Start Tunnel") {
                    Task { await model.startTunnel() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.isBusy || model.config.host.isEmpty || model.config.domain.isEmpty)

                Button("Stop Tunnel") {
                    Task { await model.stopTunnel() }
                }
                .buttonStyle(.bordered)
                .disabled(model.isBusy || model.state.mode == "idle")

                Spacer()
                if let url = model.state.tunnel.url, let destination = URL(string: url) {
                    Link(url, destination: destination)
                }
            }
        }
    }

    private var statusCard: some View {
        card(title: "Session") {
            VStack(alignment: .leading, spacing: 12) {
                statRow(label: "Tunnel Mode", value: model.state.mode)
                statRow(label: "TLS Status", value: model.state.tunnel.certStatus)
                statRow(label: "Proxy Port", value: model.state.session.proxyPort.map(String.init) ?? "-")
                statRow(label: "Started At", value: model.state.session.startedAt.map(Self.dateFormatter.string(from:)) ?? "-")
                statRow(label: "Public URL", value: model.state.tunnel.url ?? "-")
                statRow(label: "Target Host", value: model.config.targetHost)
                statRow(label: "Total Requests", value: "\(model.state.stats.totalRequests)")
                statRow(label: "1m Rate", value: String(format: "%.2f req/s", model.state.stats.rate1m))
                statRow(label: "5m Rate", value: String(format: "%.2f req/s", model.state.stats.rate5m))
                statRow(label: "p50 / p90", value: String(format: "%.1f ms / %.1f ms", model.state.stats.p50Ms, model.state.stats.p90Ms))

                if let error = model.state.tunnel.error, !error.isEmpty {
                    statRow(label: "Error", value: error)
                }

                if !model.state.requests.isEmpty {
                    Divider()
                    Text("Recent Requests")
                        .font(.headline)
                    ForEach(model.state.requests.prefix(8)) { request in
                        HStack {
                            Text(request.method)
                                .font(.system(.body, design: .monospaced))
                                .frame(width: 52, alignment: .leading)
                            Text(request.path)
                                .lineLimit(1)
                            Spacer()
                            Text("\(request.statusCode)")
                                .foregroundStyle(request.statusCode >= 500 ? .red : .secondary)
                            Text(String(format: "%.0fms", request.durationMs))
                                .foregroundStyle(.secondary)
                        }
                        .font(.system(size: 12, weight: .medium, design: .rounded))
                    }
                }
            }
        }
    }

    private var logsCard: some View {
        card(title: "Tunnel Logs") {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    if model.state.tunnelLogs.isEmpty {
                        Text("No tunnel logs yet.")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(model.state.tunnelLogs.prefix(120)), id: \.self) { line in
                            Text(line)
                                .font(.system(size: 11, design: .monospaced))
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                        }
                    }
                }
            }
            .frame(minHeight: 220)
        }
    }

    private func card<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(title)
                .font(.system(size: 18, weight: .semibold, design: .rounded))
            content()
        }
        .padding(18)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
        )
    }

    private func statRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .font(.system(.body, design: .monospaced))
                .textSelection(.enabled)
        }
    }

    private var statusLabel: String {
        switch model.state.mode {
        case "running":
            return "Tunnel running"
        case "starting":
            return "Tunnel starting"
        case "error":
            return model.state.tunnel.error ?? "Tunnel error"
        default:
            return "Idle"
        }
    }

    private var statusColor: Color {
        switch model.state.mode {
        case "running":
            return .green
        case "starting":
            return .orange
        case "error":
            return .red
        default:
            return .secondary
        }
    }

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .medium
        return formatter
    }()
}
