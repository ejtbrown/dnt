#!/usr/bin/env python3
"""DNT's native OAuth / MCP command-line client. No third-party packages."""
import argparse
import base64
import contextlib
import ctypes
import hashlib
import http.server
import json
import os
import pathlib
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

ORIGIN = "https://dnt.ejtbrown.com"
RESOURCE = ORIGIN + "/mcp"
CLIENT = ORIGIN + "/dnt-cli-client.json"
REDIRECT = "http://127.0.0.1:41239/callback"
PROTOCOL = "2025-11-25"
VERSION = "0.2.0"
TIMEOUT = 60
TOKEN_RE = re.compile(r"dnt[ar]_[A-Za-z0-9_-]{43}\Z")

class CliError(Exception):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

# Never follow redirected token/API requests. Do not dump bodies/errors that
# could include credentials. Respect the normal OS TLS trust store.
OPENER = urllib.request.build_opener(NoRedirect())
def request(url, data, headers):
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with OPENER.open(req, timeout=TIMEOUT) as response:
            return response.status, response.headers.get_content_type(), response.read(32 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers.get_content_type(), exc.read(128 * 1024)
    except (urllib.error.URLError, OSError) as exc:
        raise CliError("DNT request outcome unknown (network error). Do not blindly retry a mutation.") from None

def decode_json(raw):
    if len(raw) > 32 * 1024 * 1024:
        raise CliError("DNT response exceeds size limit; reduce the page size.")
    try:
        return json.loads(raw)
    except (UnicodeError, ValueError):
        raise CliError("DNT returned malformed JSON.") from None

def safe_text(value):
    # Redact issued token-shaped strings even in remote error text.
    return re.sub(r"dnt[ar]_[A-Za-z0-9_-]{43}", "[redacted]", str(value))

def token_request(form):
    form = {"client_id": CLIENT, "resource": RESOURCE, **form}
    status, _, raw = request(ORIGIN + "/oauth/token",
                             urllib.parse.urlencode(form).encode(),
                             {"Content-Type": "application/x-www-form-urlencoded",
                              "Accept": "application/json"})
    data = decode_json(raw)
    if status != 200:
        error = data.get("error") if isinstance(data, dict) else None
        if error == "invalid_grant":
            raise CliError("DNT authorization expired, was revoked, or refresh was already consumed. Run dnt login.")
        raise CliError("DNT token exchange failed (HTTP %d). Run dnt login." % status)
    if not isinstance(data, dict):
        raise CliError("Malformed DNT token response.")
    access, refresh, lifetime = (data.get(k) for k in
                                ("access_token", "refresh_token", "expires_in"))
    if not (isinstance(access, str) and TOKEN_RE.fullmatch(access) and access.startswith("dnta_")
            and isinstance(refresh, str) and TOKEN_RE.fullmatch(refresh) and refresh.startswith("dntr_")
            and type(lifetime) is int and 0 < lifetime <= 900 and data.get("token_type", "").lower() == "bearer"):
        raise CliError("Invalid DNT token response.")
    scopes = data.get("scope", "").split()
    if not set(scopes) <= {"dnt:read", "dnt:write"} or "dnt:read" not in scopes:
        raise CliError("Unexpected DNT token scope.")
    return {"access_token": access, "refresh_token": refresh, "expires_at": time.time() + lifetime,
            "scope": scopes, "state": "ready"}

def config_dir():
    # Prefer per-user OS application data; no checked-in or shared cache.
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA")
        if not base:
            raise CliError("LOCALAPPDATA is not defined.")
        return pathlib.Path(base) / "DNT" / "cli"
    return pathlib.Path.home() / ".config" / "dnt-cli"

def check_private(path, directory=False):
    st = path.lstat()
    if stat.S_ISLNK(st.st_mode) or (directory and not stat.S_ISDIR(st.st_mode)) or (
        not directory and not stat.S_ISREG(st.st_mode)
    ):
        raise CliError("Unsafe DNT credential path.")
    if os.name != "nt" and (st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) & 0o077):
        raise CliError("DNT credential storage must be owned by this user and inaccessible to others.")

def protect_windows(data, decrypt=False):
    # Windows DPAPI protects the credential contents with the current user's
    # account and this machine; no plaintext fallback.
    if os.name != "nt":
        return data
    from ctypes import wintypes
    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]
    buf = ctypes.create_string_buffer(data)
    incoming = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte)))
    outgoing = Blob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    fn = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    fn.restype = wintypes.BOOL
    fn.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                   ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    if not fn(ctypes.byref(incoming), None, None, None, None, 1, ctypes.byref(outgoing)):
        raise CliError("Windows credential protection failed.")
    try:
        return ctypes.string_at(outgoing.pbData, outgoing.cbData)
    finally:
        kernel.LocalFree(outgoing.pbData)

class Credentials:
    def __init__(self, directory=None):
        self.dir = directory or config_dir()
        self.path = self.dir / "credentials.json"
        self.lockpath = self.dir / "credentials.lock"

    @contextlib.contextmanager
    def locked(self):
        self.dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        check_private(self.dir, True)
        flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(self.lockpath, flags, 0o600)
        try:
            check_private(self.lockpath)
            if os.name == "nt":
                import msvcrt
                if os.fstat(fd).st_size == 0:
                    os.write(fd, b"\0")
                os.lseek(fd, 0, os.SEEK_SET)
                # LK_LOCK retries for only ~10 seconds. Explicitly wait for
                # the other process's refresh/login instead of consuming twice.
                until = time.monotonic() + 660
                while True:
                    try:
                        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                        break
                    except OSError:
                        if time.monotonic() >= until:
                            raise CliError("Timed out waiting for the DNT credential lock.")
                        time.sleep(0.2)
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX)
            try:
                yield
            finally:
                if os.name == "nt":
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)

    def load(self):
        try:
            check_private(self.path)
        except FileNotFoundError:
            return None
        data = self.path.read_bytes()
        try:
            record = json.loads(protect_windows(data, decrypt=True))
        except (UnicodeError, ValueError):
            raise CliError("DNT credential storage is unreadable. Run dnt login.") from None
        if not isinstance(record, dict):
            raise CliError("DNT credential storage is invalid.")
        return record

    def save(self, record):
        # Atomic replacement; if refresh dies after marking the previous token
        # in flight, the next process sees the marker and will never reuse it.
        data = protect_windows(json.dumps(record, separators=(",", ":")).encode())
        fd, name = tempfile.mkstemp(prefix=".credentials-", dir=self.dir)
        try:
            if os.name != "nt":
                os.fchmod(fd, 0o600)
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
            if os.name != "nt":
                dfd = os.open(self.dir, os.O_RDONLY)
                try:
                    os.fsync(dfd)
                finally:
                    os.close(dfd)
        finally:
            if os.path.exists(name):
                os.unlink(name)

    def usable(self, rejected=None):
        with self.locked():
            record = self.load()
            if not record:
                raise CliError("No DNT credentials. Run dnt login.")
            if record.get("state") != "ready":
                raise CliError("Previous refresh outcome unknown; refusing to reuse the single-use token. Run dnt logout, then dnt login.")
            if not isinstance(record.get("expires_at"), (int, float)):
                raise CliError("Invalid DNT credentials. Run dnt logout, then dnt login.")
            access = record.get("access_token")
            if isinstance(access, str) and TOKEN_RE.fullmatch(access) and access.startswith("dnta_") and (
                record["expires_at"] > time.time() + 60 and access != rejected
            ):
                return access
            refresh = record.get("refresh_token")
            if not isinstance(refresh, str) or not TOKEN_RE.fullmatch(refresh) or not refresh.startswith("dntr_"):
                raise CliError("Invalid DNT refresh token. Run dnt logout, then dnt login.")
            # Commit the marker before transmitting the refresh. This is
            # fail-closed even if killed or disconnected before receiving a reply.
            self.save({**record, "state": "refresh_in_flight"})
            newer = token_request({"grant_type": "refresh_token", "refresh_token": refresh})
            self.save(newer)
            return newer["access_token"]

    def login(self, no_browser=False, read_only=False):
        with self.locked():
            if self.load():
                raise CliError("A DNT grant already exists. Revoke it using dnt logout before reconnecting.")
            verifier = secrets.token_urlsafe(48)
            state = secrets.token_urlsafe(32)
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
            server = make_callback_server(state)
            query = urllib.parse.urlencode({
                "client_id": CLIENT, "redirect_uri": REDIRECT, "response_type": "code",
                "code_challenge": challenge, "code_challenge_method": "S256",
                "state": state, "resource": RESOURCE,
                "scope": "dnt:read" if read_only else "dnt:read dnt:write",
            })
            # This URL contains a state and code challenge, not credentials,
            # and is needed for a human to complete login. Do not log callback URLs.
            url = ORIGIN + "/oauth/authorize?" + query
            try:
                print("Open in a browser on this machine to authorize DNT CLI:", file=sys.stderr, flush=True)
                print(url, file=sys.stderr, flush=True)
                if not no_browser:
                    webbrowser.open(url)
                until = time.monotonic() + 600
                while server.result is None and time.monotonic() < until:
                    server.handle_request()
                if not server.result:
                    raise CliError("DNT login timed out.")
                if server.result.get("error"):
                    raise CliError("DNT sign-in was denied or failed.")
                record = token_request({"grant_type": "authorization_code", "code": server.result["code"],
                                        "code_verifier": verifier, "redirect_uri": REDIRECT})
                self.save(record)
            finally:
                server.server_close()
            return {"authenticated": True, "scope": record["scope"]}

    def logout(self):
        with self.locked():
            record = self.load()
            if not record:
                return {"authenticated": False}
            refresh = record.get("refresh_token")
            if not isinstance(refresh, str) or not TOKEN_RE.fullmatch(refresh):
                raise CliError("Stored grant is invalid; no token was sent to the server.")
            status, _, _ = request(ORIGIN + "/oauth/revoke",
                                   urllib.parse.urlencode({"client_id": CLIENT, "token": refresh}).encode(),
                                   {"Content-Type": "application/x-www-form-urlencoded"})
            if status != 200:
                raise CliError("Grant revocation failed (HTTP %d). Credentials retained for revocation retry." % status)
            self.path.unlink()
            return {"authenticated": False, "revoked": True}

    def status(self):
        with self.locked():
            record = self.load()
            if not record:
                return {"authenticated": False}
            return {"authenticated": record.get("state") == "ready",
                    "state": record.get("state"), "scope": record.get("scope"),
                    "access_token_expired": record.get("expires_at", 0) <= time.time()}

def make_callback_server(state):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass  # authorization code must never appear in logs
        def do_GET(self):
            url = urllib.parse.urlsplit(self.path)
            data = urllib.parse.parse_qs(url.query, keep_blank_values=True)
            if (url.path != "/callback" or self.headers.get("Host") != "127.0.0.1:41239"
                or len(data.get("state", [])) != 1 or not secrets.compare_digest(data["state"][0], state)
                or data.get("iss") != [ORIGIN]
                or not ((len(data.get("code", [])) == 1 and data["code"][0] and not data.get("error"))
                        or (len(data.get("error", [])) == 1 and data["error"][0] and not data.get("code")))):
                self.send_error(400, "Invalid OAuth callback")
                return
            self.server.result = {k: vs[0] for k, vs in data.items() if len(vs) == 1}
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'none'")
            self.end_headers()
            self.wfile.write(b"<!doctype html><title>DNT CLI</title><p>Return to the terminal to check the DNT connection result. You may close this tab.</p>")
    class Server(http.server.HTTPServer):
        allow_reuse_address = os.name != "nt"
    try:
        server = Server(("127.0.0.1", 41239), Handler)
    except OSError:
        raise CliError("Cannot bind the dedicated OAuth callback on 127.0.0.1:41239; close an earlier login or resolve the port conflict.") from None
    server.timeout = 1
    server.result = None
    return server

def rpc(method, params=None, token=None, notification=False):
    body = {"jsonrpc": "2.0", "method": method, "params": params or {}}
    rpc_id = secrets.token_hex(12)
    if not notification:
        body["id"] = rpc_id
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
               "MCP-Protocol-Version": PROTOCOL}
    if token:
        headers["Authorization"] = "Bearer " + token
    status, content_type, raw = request(RESOURCE, json.dumps(body, ensure_ascii=False).encode(), headers)
    if status == 401:
        raise Unauthorized()
    if notification and status in (200, 202, 204):
        return None
    if status != 200:
        raise CliError("DNT MCP request failed (HTTP %d). Check current state before retrying a write." % status)
    if content_type == "text/event-stream":
        # DNT currently sends JSON; handle SSE response framing if negotiated.
        match = None
        for event in raw.decode("utf-8").replace("\r\n", "\n").split("\n\n"):
            data = "\n".join(line[5:].lstrip(" ") for line in event.splitlines() if line.startswith("data:"))
            if data:
                candidate = decode_json(data.encode())
                if isinstance(candidate, dict) and candidate.get("id") == rpc_id:
                    match = candidate
                    break
        response = match
    else:
        response = decode_json(raw)
    if not isinstance(response, dict) or response.get("jsonrpc") != "2.0" or response.get("id") != rpc_id:
        raise CliError("Unexpected DNT JSON-RPC response.")
    if "error" in response:
        error = response["error"]
        raise CliError("DNT JSON-RPC error: " + safe_text(error.get("message", "Unknown error")) if isinstance(error, dict) else "DNT JSON-RPC error.")
    if "result" not in response:
        raise CliError("DNT MCP response is missing its result.")
    return response["result"]

class Unauthorized(CliError):
    def __init__(self):
        super().__init__("DNT rejected authorization (HTTP 401); mutation was not replayed. Run dnt status or dnt login.")

def initialize(token=None):
    response = rpc("initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                 "clientInfo": {"name": "dnt-cli", "version": VERSION}}, token)
    if response.get("protocolVersion") != PROTOCOL:
        raise CliError("DNT MCP protocol version mismatch.")
    rpc("notifications/initialized", token=token, notification=True)

def catalog(token=None):
    initialize(token)
    tools = []
    cursor = None
    seen = set()
    while True:
        result = rpc("tools/list", {"cursor": cursor} if cursor else {}, token)
        tools.extend(result.get("tools", []))
        cursor = result.get("nextCursor")
        if not cursor:
            return tools
        if cursor in seen:
            raise CliError("DNT tools/list returned a repeated cursor.")
        seen.add(cursor)

def invoke(name, arguments, agent, credentials):
    tools = catalog()
    tool = next((t for t in tools if t["name"] == name), None)
    if tool is None:
        raise CliError("Unknown DNT tool: " + name + ". Run dnt tools.")
    is_read = tool.get("annotations", {}).get("readOnlyHint") is True
    if not is_read:
        if "agentName" not in tool.get("inputSchema", {}).get("properties", {}):
            raise CliError("Unknown mutation schema; refusing to write without attribution.")
        arguments.setdefault("agentName", agent)
        if not isinstance(arguments["agentName"], str) or not arguments["agentName"].strip():
            raise CliError("agentName must be a nonempty string.")
    token = credentials.usable()
    initialize(token)
    try:
        result = rpc("tools/call", {"name": name, "arguments": arguments}, token)
    except Unauthorized:
        # Only a read may be replayed; if another process already refreshed,
        # usable() adopts that token rather than consuming an old generation.
        if not is_read:
            raise
        token = credentials.usable(rejected=token)
        initialize(token)
        result = rpc("tools/call", {"name": name, "arguments": arguments}, token)
    if result.get("isError"):
        details = [safe_text(c.get("text", "")) for c in result.get("content", []) if c.get("type") == "text"]
        raise CliError("DNT tool error: " + ("; ".join(details) or "unspecified tool error"))
    if "structuredContent" in result:
        value = result["structuredContent"]
        if isinstance(value, dict) and set(value) == {"result"}:
            return value["result"]
        return value
    return result

def secret_exec(opts, cred):
    command = opts.argv[1:] if opts.argv[:1] == ["--"] else opts.argv
    if not command:
        raise CliError("Specify a trusted executable after --.")
    matches = []
    args = {"project": opts.project}
    seen = set()
    while True:
        page = invoke("list_granted_secrets", args, opts.agent, cred)
        matches.extend(x["id"] for x in page["items"] if
                       (x["id"] == opts.secret or x["name"] == opts.secret))
        cursor = page.get("nextCursor")
        if not cursor:
            break
        if cursor in seen:
            raise CliError("Invalid pagination.")
        seen.add(cursor)
        args["cursor"] = cursor
    if len(matches) != 1:
        raise CliError("Expected one granted secret. Use a unique name or UUID.")
    data = invoke("reveal_granted_secret", {"project": opts.project, "secretId": matches[0]},
                  opts.agent, cred)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("DNT_SECRET_")}
    for key, value in data["fields"].items():
        name = "DNT_SECRET_" + re.sub("[^A-Z0-9_]", "_", key.upper())
        if name in env or not isinstance(value, str) or not value or "\x00" in value:
            raise CliError("Invalid or colliding secret fields.")
        env[name] = value
    if not data["fields"]:
        raise CliError("No fields available.")
    return subprocess.run(command, env=env, shell=False, check=False).returncode


def options():
    parser = argparse.ArgumentParser(prog="dnt", description="DNT CLI using the authenticated user's OAuth grant. Outputs JSON.")
    parser.add_argument("--version", action="version", version=VERSION)
    sub = parser.add_subparsers(dest="command", required=True)
    login = sub.add_parser("login", help="Authorize this OS user's CLI with a new DNT grant")
    login.add_argument("--no-browser", action="store_true")
    login.add_argument("--read-only", action="store_true")
    sub.add_parser("logout", help="Revoke the grant and remove its local credentials")
    sub.add_parser("status", help="Show local auth status without credentials")
    sub.add_parser("tools", help="Discover the complete live DNT MCP tool catalog")
    describe = sub.add_parser("describe", help="Describe a tool and its JSON input schema")
    describe.add_argument("tool")
    call = sub.add_parser("call", help="Call a DNT MCP tool; JSON arguments from a string, file or stdin")
    call.add_argument("tool")
    args = call.add_mutually_exclusive_group()
    args.add_argument("--json", default=None, help="JSON object")
    args.add_argument("--file", help="Path to a JSON file or '-' for stdin")
    call.add_argument("--agent", default=os.environ.get("DNT_AGENT_NAME", "Codex"),
                      help="Write attribution label (default Codex)")
    secret = sub.add_parser("secrets")
    actions = secret.add_subparsers(dest="action", required=True)
    for name in ("enroll", "exec"):
        action = actions.add_parser(name)
        action.add_argument("--project", required=True)
        action.add_argument("--agent", default="Codex")
        if name == "enroll":
            action.add_argument("--label", required=True)
        else:
            action.add_argument("--secret", required=True)
            action.add_argument("argv", nargs=argparse.REMAINDER)
    return parser

def main(argv=None):
    try:
        opts = options().parse_args(argv)
        cred = Credentials()
        if opts.command == "secrets":
            if opts.action == "exec":
                return secret_exec(opts, cred)
            result = invoke("enroll_secret_agent", {"project": opts.project, "label": opts.label}, opts.agent, cred)
        elif opts.command == "login":
            result = cred.login(opts.no_browser, opts.read_only)
        elif opts.command == "logout":
            result = cred.logout()
        elif opts.command == "status":
            result = cred.status()
        elif opts.command in ("tools", "describe"):
            result = catalog()
            if opts.command == "describe":
                result = next((t for t in result if t["name"] == opts.tool), None)
                if result is None:
                    raise CliError("Unknown DNT tool.")
        else:
            if opts.file:
                raw = sys.stdin.read() if opts.file == "-" else pathlib.Path(opts.file).read_text(encoding="utf-8")
            else:
                raw = opts.json or "{}"
            args = json.loads(raw)
            if not isinstance(args, dict):
                raise CliError("Tool arguments must be a JSON object.")
            result = invoke(opts.tool, args, opts.agent, cred)
        print(json.dumps(result, ensure_ascii=True, indent=2))
        return 0
    except (CliError, OSError, ValueError, KeyError, TypeError) as exc:
        print("dnt: " + (safe_text(exc) if isinstance(exc, CliError) else "Invalid arguments, storage, or protocol response."), file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("dnt: interrupted; check remote state before retrying any mutation.", file=sys.stderr)
        return 130

if __name__ == "__main__":
    raise SystemExit(main())
