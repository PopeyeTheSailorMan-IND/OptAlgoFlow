import json
import ssl
import threading
import time
import urllib.parse
from typing import Any, Dict, Optional, Tuple
import httpx
import requests
from fyers_apiv3.fyersModel import Config


DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
_ORIG_SESSION_REQUEST = requests.sessions.Session.request
_REQUESTS_PATCHED = False
_WS_PATCHED = False
_POOL_LOCK = threading.Lock()
_POOLED_CLIENTS: Dict[Tuple[bool, bool], httpx.Client] = {}
_SYM_TOKEN_LOCK = threading.Lock()
_SYM_TOKEN_CACHE: Dict[str, str] = {}
_SYM_TOKEN_MAX = 3000


def build_ssl_context(tls_12_only: bool = False) -> ssl.SSLContext:
    """Creates an SSL context resilient to OpenSSL 3.0 unexpected-EOF disconnects."""
    ctx = ssl.create_default_context()
    ctx.options |= getattr(ssl, "OP_IGNORE_UNEXPECTED_EOF", 0)
    if tls_12_only:
        ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    return ctx


def _get_pooled_client(force_ipv4: bool, tls_12_only: bool) -> httpx.Client:
    """Returns a thread-safe persistent httpx.Client with HTTP keep-alive pooling."""
    key = (force_ipv4, tls_12_only)
    with _POOL_LOCK:
        client = _POOLED_CLIENTS.get(key)
        if client is None or client.is_closed:
            ssl_ctx = build_ssl_context(tls_12_only=tls_12_only)
            transport = httpx.HTTPTransport(
                verify=ssl_ctx,
                local_address="0.0.0.0" if force_ipv4 else None,
            )
            client = httpx.Client(
                transport=transport,
                limits=httpx.Limits(max_keepalive_connections=20, max_connections=30, keepalive_expiry=30.0),
            )
            _POOLED_CLIENTS[key] = client
        return client


def _reset_pooled_client(force_ipv4: bool, tls_12_only: bool) -> None:
    """Evicts and closes a broken pooled client so the next attempt opens a clean socket."""
    key = (force_ipv4, tls_12_only)
    with _POOL_LOCK:
        client = _POOLED_CLIENTS.pop(key, None)
    if client is not None:
        try:
            client.close()
        except Exception:
            pass


def resilient_fyers_request_raw(
    method: str,
    url: str,
    *,
    json_data: Any = None,
    data: Any = None,
    params: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 12.0,
    retry_on_read_error: bool = True,
) -> Tuple[int, bytes, Dict[str, str]]:
    """
    Executes an HTTPS request against FYERS endpoints using a persistent keep-alive
    connection pool, OpenSSL 3.0 EOF tolerance, and progressive IPv4 / TLS 1.2 fallback
    on transient TLS or socket drops.
    Returns (status_code, content_bytes, headers_dict).
    """
    req_headers: Dict[str, str] = {
        "Accept": "application/json",
        "User-Agent": DEFAULT_USER_AGENT,
        "Connection": "keep-alive",
    }
    if json_data is not None:
        req_headers["Content-Type"] = "application/json"
    if headers:
        for k, v in headers.items():
            kl = k.lower()
            if kl == "user-agent" and isinstance(v, str) and v.startswith("python-requests/"):
                continue
            if kl == "connection":
                continue
            req_headers[k] = v

    strategies = [
        ("default TLS + keep-alive", False, False),
        ("IPv4 + ignore EOF", True, False),
        ("IPv4 + TLS 1.2", True, True),
        ("default + TLS 1.2", False, True),
    ]

    last_exc: Optional[Exception] = None
    for idx, (label, force_ipv4, tls_12_only) in enumerate(strategies):
        client = _get_pooled_client(force_ipv4, tls_12_only)
        try:
            resp = client.request(
                method=method.upper(),
                url=url,
                json=json_data,
                content=data if isinstance(data, (bytes, str)) else None,
                data=data if isinstance(data, dict) else None,
                params=params,
                headers=req_headers,
                timeout=timeout,
            )
            if resp.status_code >= 500 and retry_on_read_error and idx < len(strategies) - 1:
                print(f"[FYERS HTTP] {method} {url} attempt {idx + 1} ({label}) got HTTP {resp.status_code}; retrying...")
                time.sleep(0.25 * (idx + 1))
                continue
            return resp.status_code, resp.content, dict(resp.headers)
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            last_exc = exc
            _reset_pooled_client(force_ipv4, tls_12_only)
            print(f"[FYERS HTTP] {method} {url} connect attempt {idx + 1} ({label}) failed: {exc}")
            if idx < len(strategies) - 1:
                time.sleep(0.25 * (idx + 1))
        except (httpx.HTTPError, ssl.SSLError, OSError) as exc:
            last_exc = exc
            _reset_pooled_client(force_ipv4, tls_12_only)
            print(f"[FYERS HTTP] {method} {url} attempt {idx + 1} ({label}) failed: {exc}")
            if not retry_on_read_error or idx >= len(strategies) - 1:
                break
            time.sleep(0.25 * (idx + 1))

    raise RuntimeError(f"FYERS request failed ({method} {url}): {last_exc}")


def resilient_fyers_request(
    method: str,
    url: str,
    *,
    json_data: Optional[Dict[str, Any]] = None,
    params: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 12.0,
    retry_on_read_error: bool = True,
) -> Dict[str, Any]:
    """Convenience wrapper returning parsed JSON dict from resilient_fyers_request_raw."""
    status_code, content, _ = resilient_fyers_request_raw(
        method,
        url,
        json_data=json_data,
        params=params,
        headers=headers,
        timeout=timeout,
        retry_on_read_error=retry_on_read_error,
    )
    try:
        return json.loads(content.decode("utf-8"))
    except ValueError:
        preview = content.decode("utf-8", errors="replace")[:200]
        return {"s": "error", "code": status_code, "message": f"HTTP {status_code}: {preview}"}


def install_fyers_requests_patch() -> None:
    """
    Routes any requests.Session.request targeting *.fyers.in through resilient_fyers_request_raw
    so fyers_apiv3 internals (including FyersDataSocket SymbolConversion) avoid SSLEOFError.
    """
    global _REQUESTS_PATCHED
    if _REQUESTS_PATCHED:
        return

    def _patched_session_request(self, method, url, *args, **kwargs):
        url_str = str(url)
        parsed = urllib.parse.urlparse(url_str)
        host = (parsed.hostname or "").lower()
        if parsed.scheme == "https" and (host == "fyers.in" or host.endswith(".fyers.in")):
            merged_headers: Dict[str, str] = {}
            if isinstance(self.headers, dict):
                merged_headers.update({str(k): str(v) for k, v in self.headers.items()})
            extra_headers = kwargs.get("headers")
            if isinstance(extra_headers, dict):
                merged_headers.update({str(k): str(v) for k, v in extra_headers.items()})

            method_up = str(method).upper()
            is_order = "/order" in parsed.path.lower()
            retry_on_read = (method_up == "GET") or ("/symbol-token" in parsed.path) or ("/validate-authcode" in parsed.path) or (not is_order)

            raw_timeout = kwargs.get("timeout")
            timeout_val = min(float(raw_timeout[0] if isinstance(raw_timeout, tuple) else (raw_timeout or 6.0)), 8.0)

            # Fast in-memory cache for /data/symbol-token so WS reconnects avoid redundant HTTPS lookups
            is_sym_token = method_up == "POST" and parsed.path.rstrip("/").endswith("/data/symbol-token")
            req_json = kwargs.get("json")
            missing_syms = None
            cached_valid: Dict[str, str] = {}
            if is_sym_token and isinstance(req_json, dict) and isinstance(req_json.get("symbols"), list):
                req_syms = [str(s) for s in req_json["symbols"] if s]
                with _SYM_TOKEN_LOCK:
                    cached_valid = {s: _SYM_TOKEN_CACHE[s] for s in req_syms if s in _SYM_TOKEN_CACHE}
                missing_syms = [s for s in req_syms if s not in cached_valid]
                if not missing_syms and req_syms:
                    cached_payload = json.dumps({"s": "ok", "validSymbol": cached_valid, "invalidSymbol": []}).encode("utf-8")
                    resp = requests.Response()
                    resp.status_code = 200
                    resp._content = cached_payload
                    resp.headers["Content-Type"] = "application/json"
                    resp.url = url_str
                    resp.encoding = "utf-8"
                    return resp
                if missing_syms and len(missing_syms) < len(req_syms):
                    req_json = {"symbols": missing_syms}

            try:
                status_code, content, resp_headers = resilient_fyers_request_raw(
                    method_up,
                    url_str,
                    json_data=req_json,
                    data=kwargs.get("data"),
                    params=kwargs.get("params"),
                    headers=merged_headers,
                    timeout=timeout_val,
                    retry_on_read_error=retry_on_read,
                )
            except Exception as exc:
                raise requests.exceptions.SSLError(str(exc)) from exc

            if is_sym_token and status_code == 200:
                try:
                    parsed_body = json.loads(content.decode("utf-8"))
                    if isinstance(parsed_body, dict) and parsed_body.get("s") == "ok":
                        new_valid = parsed_body.get("validSymbol") or {}
                        if isinstance(new_valid, dict) and new_valid:
                            with _SYM_TOKEN_LOCK:
                                if len(_SYM_TOKEN_CACHE) + len(new_valid) > _SYM_TOKEN_MAX:
                                    _SYM_TOKEN_CACHE.clear()
                                _SYM_TOKEN_CACHE.update(new_valid)
                        if cached_valid:
                            merged_valid = dict(cached_valid)
                            if isinstance(new_valid, dict):
                                merged_valid.update(new_valid)
                            parsed_body["validSymbol"] = merged_valid
                            content = json.dumps(parsed_body).encode("utf-8")
                except Exception:
                    pass

            resp = requests.Response()
            resp.status_code = status_code
            resp._content = content
            resp.headers.update(resp_headers)
            resp.url = url_str
            resp.encoding = "utf-8"
            return resp

        return _ORIG_SESSION_REQUEST(self, method, url, *args, **kwargs)

    requests.sessions.Session.request = _patched_session_request
    _REQUESTS_PATCHED = True


install_fyers_requests_patch()


def install_fyers_websocket_patch() -> None:
    """
    Patches websocket-client's address resolution and socket connect loop so:
    1. *.fyers.in prefers IPv4 (AF_INET) before IPv6 (AF_INET6) when available,
       preventing 21s WinError 10060 timeouts on networks with broken IPv6 routing.
    2. _open_socket retries the next resolved address on any socket connect error
       (including TimeoutError / WSAETIMEDOUT) with a bounded 5s connect timeout,
       then restores the caller's original socket timeout for steady-state recv().
    """
    global _WS_PATCHED
    if _WS_PATCHED:
        return
    try:
        import errno
        import socket
        import websocket._http as ws_http
    except Exception:
        return

    orig_get_addrinfo_list = ws_http._get_addrinfo_list
    orig_open_socket = getattr(ws_http, "_open_socket", None)

    def _patched_get_addrinfo_list(hostname, port: int, is_secure: bool, proxy):
        addrinfo_list, need_tunnel, auth = orig_get_addrinfo_list(hostname, port, is_secure, proxy)
        host_l = str(hostname or "").lower()
        if not need_tunnel and (host_l == "fyers.in" or host_l.endswith(".fyers.in")) and addrinfo_list:
            ipv4 = [a for a in addrinfo_list if a[0] == socket.AF_INET]
            other = [a for a in addrinfo_list if a[0] != socket.AF_INET]
            if ipv4:
                addrinfo_list = ipv4 + other
        return addrinfo_list, need_tunnel, auth

    def _patched_open_socket(addrinfo_list, sockopt, timeout):
        last_err = None
        connect_timeout = min(float(timeout), 5.0) if timeout is not None else 5.0
        for addrinfo in addrinfo_list:
            family, socktype, proto = addrinfo[:3]
            address = addrinfo[4]
            sock = socket.socket(family, socktype, proto)
            try:
                sock.settimeout(connect_timeout)
                for opts in ws_http.DEFAULT_SOCKET_OPTION:
                    sock.setsockopt(*opts)
                for opts in sockopt:
                    sock.setsockopt(*opts)
                sock.connect(address)
                sock.settimeout(timeout)
                return sock
            except OSError as error:
                try:
                    sock.close()
                except Exception:
                    pass
                error.remote_ip = str(address[0])
                last_err = error
                # Preserve immediate raise only for non-connection-fallback fatal errors if needed,
                # otherwise fall through to try remaining IPv4/IPv6 addresses.
                if getattr(error, "errno", None) == errno.EBADF:
                    raise
        if last_err is not None:
            raise last_err
        raise OSError("No reachable address in addrinfo_list")

    ws_http._get_addrinfo_list = _patched_get_addrinfo_list
    if callable(orig_open_socket):
        ws_http._open_socket = _patched_open_socket
    _WS_PATCHED = True


install_fyers_websocket_patch()


class ResilientFyersService:
    """
    Drop-in replacement for fyers_apiv3.fyersModel.FyersServiceSync that uses
    resilient_fyers_request instead of bare un-timeouted requests calls.
    """

    def __init__(self, api_logger, request_logger):
        self.api_logger = api_logger
        self.request_logger = request_logger
        self.content = "application/json"

    def _call(
        self,
        method: str,
        api: str,
        header: str,
        *,
        data: Optional[Dict[str, Any]] = None,
        data_flag: bool = False,
        retry_on_read_error: bool = True,
    ) -> Dict[str, Any]:
        base = Config.DATA_API if data_flag else Config.API
        url = base + api
        headers = {
            "Authorization": header,
            "Content-Type": self.content,
            "version": "3",
        }
        try:
            payload = resilient_fyers_request(
                method,
                url,
                json_data=data if method != "GET" else None,
                params=data if method == "GET" else None,
                headers=headers,
                timeout=6.0,
                retry_on_read_error=retry_on_read_error,
            )
            self.request_logger.debug({"Status Code": payload.get("code", 200), "API": api})
            self.api_logger.debug({"URL": url, "Response": payload})
            return payload
        except Exception as exc:
            self.api_logger.error({"API": api, "error": str(exc)})
            return {"s": "error", "code": -99, "message": str(exc)}

    def get_call(self, api: str, header: str, data=None, data_flag=False) -> dict:
        return self._call("GET", api, header, data=data, data_flag=data_flag, retry_on_read_error=True)

    def post_call(self, api: str, header: str, data=None) -> dict:
        is_order = "/order" in api
        return self._call("POST", api, header, data=data, retry_on_read_error=not is_order)

    def delete_call(self, api: str, header: str, data) -> dict:
        is_order = "/order" in api
        return self._call("DELETE", api, header, data=data, retry_on_read_error=not is_order)

    def patch_call(self, api: str, header: str, data) -> dict:
        is_order = "/order" in api
        return self._call("PATCH", api, header, data=data, retry_on_read_error=not is_order)
