from pathlib import Path

import pytest

from pgrok_fastapi.config import parse_key_value, read_config_file, validate_config_update, write_config_file
from pgrok_fastapi.models import ConfigUpdateModel


def test_parse_key_value_ignores_comments() -> None:
    variables = parse_key_value(
        """
        # comment
        PGROK_HOST=example.com
        PGROK_DOMAIN=example.dev
        """
    )
    assert variables == {"PGROK_HOST": "example.com", "PGROK_DOMAIN": "example.dev"}


def test_validate_config_update_rejects_invalid_host() -> None:
    with pytest.raises(ValueError):
        validate_config_update(
            ConfigUpdateModel(
                host="https://example.com",
                domain="example.dev",
                user="pgrok",
                sshKey="~/.ssh/id_ed25519",
            )
        )


def test_write_and_read_config_round_trip(tmp_path: Path) -> None:
    config_path = tmp_path / "config"
    key_path = tmp_path / "id_ed25519"
    key_path.write_text("private-key")

    update = validate_config_update(
        ConfigUpdateModel(
            host="example.com",
            domain="example.dev",
            user="pgrok",
            sshKey=str(key_path),
        )
    )
    write_config_file(update, path=config_path)
    stored = read_config_file(config_path)

    assert stored is not None
    assert stored.host == "example.com"
    assert stored.domain == "example.dev"
    assert stored.user == "pgrok"
    assert stored.ssh_key == str(key_path)
