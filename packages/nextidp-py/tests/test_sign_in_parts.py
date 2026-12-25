from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from nextidp import IdpError
from nextidp._config import resolve_config
from nextidp._cookies import CHUNK_SIZE, clear_cookie, parse_cookies, read_cookie, write_cookie
from nextidp._return_path import safe_path
from nextidp._sealed import Sealer
from nextidp._session import parse_flow, parse_stored_session

if TYPE_CHECKING:
    from tests.conftest import Clock

VECTORS = json.loads(Path(__file__).with_name("sealed_vectors.json").read_text(encoding="utf-8"))
SECRET = "a test secret that is at least thirty-two characters long"


class TestSettings:
    def test_derive_the_redirect_uri_post_logout_uri_and_cookie_names(self) -> None:
        config = resolve_config(
            {
                "issuer": "https://auth.example.test/",
                "client_id": "c",
                "app_url": "https://app.example.test/",
                "secret": SECRET,
                "base_path": "/oidc",
                "after_sign_out": "/bye",
                "env": {},
            }
        )
        assert config.issuer == "https://auth.example.test"
        assert config.redirect_uri == "https://app.example.test/oidc/callback"
        assert config.post_logout_redirect_uri == "https://app.example.test/bye"
        assert config.backchannel_logout_uri == "https://app.example.test/oidc/backchannel-logout"
        assert (config.cookies.session, config.cookies.flow, config.cookies.signed_out) == (
            "__Host-nextidp.session",
            "__Host-nextidp.flow",
            "__Secure-nextidp.signed-out",
        )

    def test_read_idp_variables_when_an_option_isnt_passed(self) -> None:
        env = {
            "IDP_ISSUER": "https://auth.example.test",
            "IDP_CLIENT_ID": "from-env",
            "IDP_APP_URL": "http://localhost:3000",
            "IDP_SECRET": f"{SECRET}, another secret that is at least thirty-two long",
            "IDP_SCOPES": "openid email",
        }
        config = resolve_config({"client_id": "option", "env": env})
        assert config.client_id == "option"
        assert len(config.secrets) == 2
        assert config.scope == "openid email"
        assert not config.secure
        assert config.cookies.session == "nextidp.session"

    def test_name_every_setting_thats_wrong_without_repeating_values(self) -> None:
        with pytest.raises(IdpError) as caught:
            resolve_config(
                {
                    "issuer": "not a url",
                    "app_url": "https://app.example.test/path",
                    "secret": "short-and-secret",
                    "scopes": "email",
                    "base_path": "/auth/",
                    "after_sign_in": "https://evil.example",
                    "env": {},
                }
            )
        message = caught.value.message
        for problem in (
            "issuer (IDP_ISSUER) must be a URL",
            "app_url (IDP_APP_URL) must be an origin",
            "client_id (IDP_CLIENT_ID) is required",
            "secret (IDP_SECRET) must be at least 32 characters",
            "scopes (IDP_SCOPES) must include openid",
            "base_path must be a path like /auth",
            "after_sign_in must be a path of this app",
        ):
            assert problem in message
        assert "short-and-secret" not in message


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("/orders?page=2#top", "/orders?page=2#top"),
        ("/a/../b", "/b"),
        ("/with space", "/with%20space"),
        ("//evil.example", None),
        ("/\\evil.example", None),
        ("https://evil.example", None),
        ("javascript:alert(1)", None),
        ("/line\nbreak", None),
        ("/.//evil.example/login", None),
        ("/a/..//evil.example/login", None),
        ("/%2e%2e//evil.example/login", "/%2e%2e//evil.example/login"),
        ("relative", None),
        (None, None),
    ],
)
def test_safe_path(value: str | None, expected: str | None) -> None:
    assert safe_path(value) == expected


class TestCookies:
    def test_parse_a_header_keeping_the_first_of_a_name_sent_twice(self) -> None:
        assert parse_cookies('a=1; b="2"; a=3; =x; c') == {"a": "1", "b": "2"}

    def test_split_a_big_value_read_it_back_and_expire_what_it_replaces(self) -> None:
        big = "x" * (CHUNK_SIZE * 2 + 10)
        written = write_cookie({"s": "old"}, "s", big, secure=True, max_age=60)
        jar = {line.split("=", 1)[0]: line.split("=", 1)[1].split(";")[0] for line in written}
        assert list(jar) == ["s.0", "s.1", "s.2", "s"]
        assert read_cookie({k: v for k, v in jar.items() if k != "s"}, "s") == big
        small = write_cookie(jar, "s", "new", secure=True, max_age=60)
        assert small[0].startswith("s=new; Path=/; Max-Age=60; HttpOnly; SameSite=Lax; Secure")
        assert sorted(line.split("=", 1)[0] for line in small[1:]) == ["s.0", "s.1", "s.2"]

    def test_clear_every_chunk_the_browser_holds(self) -> None:
        cleared = clear_cookie({"s.0": "a", "s.1": "b", "other": "c"}, "s", secure=False)
        assert [line.split("=", 1)[0] for line in cleared] == ["s", "s.0", "s.1"]
        assert all("Max-Age=0" in line for line in cleared)


class TestSealing:
    def test_open_what_the_npm_package_sealed(self) -> None:
        sealer = Sealer([VECTORS["secret"]])
        for vector in VECTORS["vectors"]:
            opened = sealer.unseal(vector["sealed"], vector["purpose"])
            assert opened is not None
            assert {k: v for k, v in opened.items() if k not in {"iat", "exp"}} == vector["payload"]
        session, flow = VECTORS["vectors"][0], VECTORS["vectors"][1]
        assert (
            parse_stored_session(sealer.unseal(session["sealed"], session["purpose"])) is not None
        )
        assert parse_flow(sealer.unseal(flow["sealed"], flow["purpose"])) is not None

    def test_open_for_that_purpose_only_and_nothing_altered_or_expired(self, clock: Clock) -> None:
        sealer = Sealer([SECRET])
        sealed = sealer.seal({"a": 1}, "nextidp:flow", 60)
        assert (sealer.unseal(sealed, "nextidp:flow") or {})["a"] == 1
        assert sealer.unseal(sealed, "nextidp:session") is None
        assert sealer.unseal(sealed[:-3] + "AAA", "nextidp:flow") is None
        clock.advance(61)
        assert sealer.unseal(sealed, "nextidp:flow") is None

    def test_seal_with_the_first_secret_and_open_with_any(self) -> None:
        old = Sealer([SECRET]).seal({"a": 1}, "p", 60)
        rotated = Sealer(["a new secret that is at least thirty-two characters", SECRET])
        assert rotated.unseal(old, "p") is not None
        assert Sealer([SECRET]).unseal(rotated.seal({"a": 1}, "p", 60), "p") is None
