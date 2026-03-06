import Foundation

struct EditableConfig: Codable, Equatable {
    var host: String = ""
    var domain: String = ""
    var user: String = "pgrok"
    var sshKey: String = "~/.ssh/id_ed25519"
    var targetHost: String = "localhost"
    var source: String = "missing"
    var configPath: String = ""
    var warning: String?
}

struct TunnelState: Codable {
    var status: String = "connecting"
    var url: String?
    var certStatus: String = "pending"
    var error: String?
}

struct ConnectionStats: Codable {
    var totalRequests: Int = 0
    var openConnections: Int = 0
    var rate1m: Double = 0
    var rate5m: Double = 0
    var p50Ms: Double = 0
    var p90Ms: Double = 0
}

struct SessionMeta: Codable {
    var subdomain: String?
    var localPort: Int?
    var proxyPort: Int?
    var webhookMode: Bool = false
    var startedAt: Date?
}

struct RequestLogEntry: Codable, Identifiable {
    var id: Int
    var sessionId: String
    var subdomain: String
    var timestamp: Date
    var method: String
    var path: String
    var statusCode: Int
    var statusText: String
    var durationMs: Double
}

struct DashboardState: Codable {
    var mode: String = "idle"
    var session: SessionMeta = .init()
    var tunnel: TunnelState = .init()
    var stats: ConnectionStats = .init()
    var requests: [RequestLogEntry] = []
    var tunnelLogs: [String] = []
    var config: EditableConfig = .init()
    var updatedAt: Date = .now
}

struct StartTunnelRequest: Codable {
    var subdomain: String
    var localPort: Int
    var webhookMode: Bool
}

struct BasicResponse: Codable {
    var ok: Bool
    var error: String?
}

struct HealthResponse: Codable {
    var status: String?
    var ok: Bool?

    var isHealthy: Bool {
        status == "ok" || ok == true
    }
}

struct ErrorResponse: Codable {
    let detail: String
}

enum BackendError: LocalizedError {
    case invalidResponse
    case server(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse:
            return "The pgrok backend returned an invalid response."
        case .server(let message):
            return message
        }
    }
}

enum JSONCoding {
    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .useDefaultKeys
        decoder.dateDecodingStrategy = .custom { value in
            let container = try value.singleValueContainer()
            let raw = try container.decode(String.self)
            if let date = makeFractionalISO8601Formatter().date(from: raw) ?? makeStandardISO8601Formatter().date(from: raw) {
                return date
            }
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid ISO8601 date: \(raw)")
        }
        return decoder
    }()

    static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return encoder
    }()
}

private func makeStandardISO8601Formatter() -> ISO8601DateFormatter {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
}

private func makeFractionalISO8601Formatter() -> ISO8601DateFormatter {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
}
