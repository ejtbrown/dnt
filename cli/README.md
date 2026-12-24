# DNT CLI

Python 3.10+ standard-library client; no third-party packages. Run `python3 dnt.py --help` on macOS/Linux or `python dnt.py --help` on Windows (or use the installed `dnt` launcher).

## Authenticate (once per OS user and machine)

- `dnt login` opens a normal DNT OAuth consent flow and listens only at 127.0.0.1:41239. Grant DNT read/write access to the new client; the authenticated account's existing DNT project roles still apply.
- `dnt login --no-browser` prints the authorization URL to stderr and waits for the state-checked callback. Open it in the correct browser on the same machine. For a headless remote dev computer, an authorized SSH local forward of port 41239 to that machine's loopback permits the browser on the SSH client to deliver the callback; only one machine's login may use that port at a time.
- `dnt login --read-only` requests only the read scope instead.
- `dnt status` reports the local grant status without network requests or token disclosure. It is not proof that authorization is still valid.
- `dnt logout` first revokes the specific machine's grant against DNT; then removes the local credential cache. Revoke and reauthorize if a refresh outcome is unknown or grant expires (30-day absolute life). A separate grant is required on every computer. Never copy a credential file to another host.

Credential storage: POSIX uses ~/.config/dnt-cli, directory 0700, files 0600; Windows uses %LOCALAPPDATA%/DNT/cli and current-user Windows DPAPI for encrypted contents. The OS releases the interprocess lock when the process exits. Refresh marks the old grant generation in flight before sending, then atomically replaces it with the new token pair; an interrupted or ambiguous attempt stops future reuse. Never put token contents in shell arguments, logs, environment variables, or source control. Local access remains under the user's OS account; no new credentials are sent to Codex.

## Use

```
dnt tools
dnt describe get_identity
dnt call get_identity
dnt describe list_projects
dnt call list_projects --json '{"limit":25}'
dnt call list_projects --file args.json
cat args.json | dnt call list_projects --file -
```

Tool names and JSON schemas are discovered live from DNT. Successful output is JSON to stdout; errors and login instructions go to stderr. For write calls, the default attribution is Codex (configurable with --agent or DNT_AGENT_NAME), and the caller can explicitly supply agentName. Follow the schema's expectedVersion and stable idempotencyKey rules; inspect versions and current state first. DNT role checks remain authoritative. A mutation is never automatically replayed. A 401 read may refresh once and replay the read only. A network failure can mean a mutation committed remotely; inspect current state before intentionally retrying.

The companion test_dnt.py uses synthetic tokens and mocked API calls; it does not access or issue real credentials. Run it with Python. Windows DPAPI and msvcrt locking are platform-specific, so validate the native Windows run as part of installation.
