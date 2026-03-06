from pgrok_fastapi.tunnel import initial_tunnel_state, parse_tunnel_message


def test_parse_tunnel_message_online() -> None:
    state = initial_tunnel_state()
    updated = parse_tunnel_message("pgrok tunnel active: https://demo.example.com", state)
    assert updated.status == "online"
    assert updated.url == "https://demo.example.com"


def test_parse_tunnel_message_error() -> None:
    state = initial_tunnel_state()
    updated = parse_tunnel_message("Error: boom", state)
    assert updated.status == "error"
    assert updated.error == "Error: boom"
