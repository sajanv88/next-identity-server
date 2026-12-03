from __future__ import annotations

from typing import TYPE_CHECKING

from nextidp._async.http import Http, RequestFailedError
from nextidp._protocol import (
    Client,
    Discovery,
    TokenResponse,
    form_of,
    oauth_error,
    parse_token_response,
)
from nextidp.errors import IdpError, IdpErrorCode

if TYPE_CHECKING:
    from collections.abc import Mapping

TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange"  # noqa: S105
ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"  # noqa: S105


async def _token_request(
    http: Http,
    discovery: Discovery,
    client: Client,
    form: dict[str, str],
    code: IdpErrorCode,
) -> TokenResponse:
    headers = client.authenticate(form)
    try:
        answer = await http.post_form(discovery.token_endpoint, form, headers)
    except RequestFailedError as error:
        raise IdpError(code, "The token endpoint didn't answer.") from error
    if not answer.ok:
        reason = oauth_error(answer.data) or answer.status
        raise IdpError(code, f"The token endpoint refused: {reason}.", status=answer.status)
    return parse_token_response(answer.data, code)


async def exchange_code(
    http: Http,
    discovery: Discovery,
    client: Client,
    *,
    code: str,
    verifier: str,
    redirect_uri: str,
    resource: str | None,
) -> TokenResponse:
    """Redeem an authorization code, proving with the PKCE verifier that this app asked for it."""
    form = form_of(
        {
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "redirect_uri": redirect_uri,
            "resource": resource,
        }
    )
    return await _token_request(http, discovery, client, form, "token_failed")


async def refresh_tokens(
    http: Http,
    discovery: Discovery,
    client: Client,
    *,
    refresh_token: str,
    resource: str | None,
) -> TokenResponse:
    """New tokens for a refresh token. The server rotates it: the old one stops working."""
    form = form_of(
        {"grant_type": "refresh_token", "refresh_token": refresh_token, "resource": resource}
    )
    return await _token_request(http, discovery, client, form, "refresh_failed")


async def client_credentials(
    http: Http,
    discovery: Discovery,
    client: Client,
    *,
    scope: str | None,
    resource: str | None,
) -> TokenResponse:
    """A service's own access token (RFC 6749 4.4)."""
    form = form_of({"grant_type": "client_credentials", "scope": scope, "resource": resource})
    return await _token_request(http, discovery, client, form, "service_token_failed")


async def exchange_access_token(
    http: Http,
    discovery: Discovery,
    client: Client,
    *,
    subject_token: str,
    resource: str,
    scope: str | None,
) -> TokenResponse:
    """The access token this API was called with, traded for one meant for another API
    (RFC 8693), with this client's own credentials.
    """
    form = form_of(
        {
            "grant_type": TOKEN_EXCHANGE_GRANT,
            "subject_token": subject_token,
            "subject_token_type": ACCESS_TOKEN_TYPE,
            "requested_token_type": ACCESS_TOKEN_TYPE,
            "resource": resource,
            "scope": scope,
        }
    )
    return await _token_request(http, discovery, client, form, "token_exchange_failed")


async def revoke_refresh_token(
    http: Http, discovery: Discovery, client: Client, refresh_token: str
) -> None:
    """Revoke a refresh token at sign-out, when the server offers revocation. Never raises."""
    if discovery.revocation_endpoint is None:
        return
    form = {"token": refresh_token, "token_type_hint": "refresh_token"}
    headers = client.authenticate(form)
    try:
        await http.post_form(discovery.revocation_endpoint, form, headers)
    except RequestFailedError:
        return


async def fetch_userinfo(http: Http, discovery: Discovery, access_token: str) -> dict[str, object]:
    """The userinfo endpoint's claims for an access token."""
    if discovery.userinfo_endpoint is None:
        raise IdpError("userinfo_failed", "The auth server has no userinfo endpoint.")
    try:
        answer = await http.get(
            discovery.userinfo_endpoint, {"Authorization": f"Bearer {access_token}"}
        )
    except RequestFailedError as error:
        raise IdpError("userinfo_failed", "The userinfo endpoint didn't answer.") from error
    if not answer.ok:
        raise IdpError(
            "userinfo_failed",
            f"The userinfo endpoint answered {answer.status}.",
            status=answer.status,
        )
    if not isinstance(answer.data, dict):
        raise IdpError("userinfo_failed", "The userinfo answer isn't an object.")
    return answer.data


async def push_authorization_request(
    http: Http, endpoint: str, client: Client, parameters: Mapping[str, str]
) -> str:
    """Post a sign-in's parameters (RFC 9126), authenticated as at the token endpoint, and
    return the request_uri. One attempt: a request_uri works once, for a minute.
    """
    form = dict(parameters)
    headers = client.authenticate(form)
    try:
        answer = await http.post_form(endpoint, form, headers)
    except RequestFailedError as error:
        raise IdpError("pushed_authorization_failed", "The PAR endpoint didn't answer.") from error
    if not answer.ok:
        reason = oauth_error(answer.data) or answer.status
        raise IdpError(
            "pushed_authorization_failed",
            f"The PAR endpoint refused: {reason}.",
            status=answer.status,
        )
    data = answer.data
    request_uri = data.get("request_uri") if isinstance(data, dict) else None
    expires_in = data.get("expires_in") if isinstance(data, dict) else None
    if (
        not isinstance(request_uri, str)
        or not request_uri
        or not isinstance(expires_in, int | float)
        or isinstance(expires_in, bool)
    ):
        raise IdpError("pushed_authorization_failed", "The PAR endpoint's answer isn't valid.")
    return request_uri
