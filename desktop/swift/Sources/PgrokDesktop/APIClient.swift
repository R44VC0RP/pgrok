import Foundation

struct APIClient {
    let baseURL: URL

    func pingHealth() async -> Bool {
        do {
            let response: BasicResponse = try await request(path: "/health", method: "GET")
            return response.ok
        } catch {
            return false
        }
    }

    func config() async throws -> EditableConfig {
        try await request(path: "/api/config", method: "GET")
    }

    func saveConfig(_ config: EditableConfig) async throws -> EditableConfig {
        try await request(path: "/api/config", method: "PUT", body: config)
    }

    func state() async throws -> DashboardState {
        try await request(path: "/api/state", method: "GET")
    }

    func startTunnel(_ payload: StartTunnelRequest) async throws -> BasicResponse {
        try await request(path: "/api/tunnel/start", method: "POST", body: payload)
    }

    func stopTunnel() async throws -> BasicResponse {
        try await request(path: "/api/tunnel/stop", method: "POST")
    }

    private func request<T: Decodable>(
        path: String,
        method: String
    ) async throws -> T {
        let request = makeRequest(path: path, method: method)
        return try await execute(request)
    }

    private func request<T: Decodable, Body: Encodable>(
        path: String,
        method: String,
        body: Body
    ) async throws -> T {
        var request = makeRequest(path: path, method: method)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONCoding.encoder.encode(body)
        return try await execute(request)
    }

    private func makeRequest(path: String, method: String) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.timeoutInterval = 15
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func execute<T: Decodable>(_ request: URLRequest) async throws -> T {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendError.invalidResponse
        }

        if (200 ..< 300).contains(http.statusCode) {
            return try JSONCoding.decoder.decode(T.self, from: data)
        }

        if let payload = try? JSONCoding.decoder.decode(ErrorResponse.self, from: data) {
            throw BackendError.server(payload.detail)
        }

        let message = String(data: data, encoding: .utf8) ?? "Backend request failed."
        throw BackendError.server(message)
    }
}
