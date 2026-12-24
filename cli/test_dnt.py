import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.parse
import urllib.request

spec = importlib.util.spec_from_file_location("dnt_cli", Path(__file__).with_name("dnt.py"))
dnt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dnt)
ACCESS = "dnta_" + "a" * 43
REFRESH = "dntr_" + "b" * 43
NEW_ACCESS = "dnta_" + "c" * 43
NEW_REFRESH = "dntr_" + "d" * 43
def rec(access=ACCESS, refresh=REFRESH, expires=None):
    return {"access_token": access, "refresh_token": refresh, "expires_at": expires or time.time()+900,
            "scope": ["dnt:read", "dnt:write"], "state": "ready"}

class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cred = dnt.Credentials(Path(self.tmp.name) / "cache")
    def tearDown(self):
        self.tmp.cleanup()
    def save(self, value):
        with self.cred.locked():
            self.cred.save(value)
    def load(self):
        with self.cred.locked():
            return self.cred.load()

    def test_entry_point(self):
        r = subprocess.run([sys.executable, str(Path(__file__).with_name("dnt.py")), "--help"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0)
        self.assertIn("Discover the complete live DNT MCP tool catalog", r.stdout)
        self.assertNotIn(ACCESS, r.stdout)

    def test_status_and_atomic_private(self):
        self.assertEqual(self.cred.status(), {"authenticated":False})
        self.save(rec())
        self.assertEqual(self.cred.usable(), ACCESS)
        self.assertEqual(self.cred.status()["scope"], ["dnt:read","dnt:write"])
        self.assertNotIn(ACCESS, json.dumps(self.cred.status()))
        if os.name != "nt":
            self.assertEqual(self.cred.path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.cred.dir.stat().st_mode & 0o777, 0o700)

    def test_reject_unsafe_cache(self):
        if os.name == "nt": self.skipTest("POSIX permission check")
        self.save(rec())
        self.cred.path.chmod(0o644)
        with self.assertRaises(dnt.CliError):
            self.cred.usable()

    def test_refresh_and_adopt_newer(self):
        self.save(rec(expires=time.time()-1))
        with patch.object(dnt,"token_request", return_value=rec(NEW_ACCESS, NEW_REFRESH)) as request:
            self.assertEqual(self.cred.usable(), NEW_ACCESS)
            self.assertEqual(self.cred.usable(rejected=ACCESS),NEW_ACCESS)
            request.assert_called_once_with({"grant_type":"refresh_token","refresh_token":REFRESH})
        self.assertEqual(self.load()["refresh_token"], NEW_REFRESH)

    def test_ambiguous_refresh_fails_closed(self):
        self.save(rec(expires=time.time()-1))
        with patch.object(dnt,"token_request", side_effect=dnt.CliError("Ambiguous")) as request:
            for _ in range(2):
                with self.assertRaises(dnt.CliError):
                    self.cred.usable()
            request.assert_called_once()
        self.assertEqual(self.load()["state"],"refresh_in_flight")

    def test_refresh_concurrent_process_lock(self):
        self.save(rec(expires=time.time()-1))
        code = """
import importlib.util, pathlib, sys, time
spec=importlib.util.spec_from_file_location('dnt',sys.argv[1]); m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
credential=m.Credentials(pathlib.Path(sys.argv[2]))
def refresh(form):
    with open(sys.argv[3],'a') as f: f.write('refresh\\n')
    time.sleep(0.3)
    return {"access_token":"dnta_"+"c"*43,"refresh_token":"dntr_"+"d"*43,"expires_at":time.time()+900,"scope":["dnt:read","dnt:write"],"state":"ready"}
m.token_request=refresh
assert credential.usable() == "dnta_"+"c"*43
"""
        path=Path(self.tmp.name)/"refresh_count"
        args=[sys.executable,"-c",code,str(Path(__file__).with_name("dnt.py")),str(self.cred.dir),str(path)]
        ps=[subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE) for _ in range(4)]
        for p in ps:
            p.communicate(timeout=30)
            self.assertEqual(p.returncode,0)
        self.assertEqual(path.read_text(),"refresh\n")

    def test_token_contract(self):
        data={"access_token":ACCESS,"refresh_token":REFRESH,"token_type":"Bearer","expires_in":900,"scope":"dnt:read dnt:write"}
        with patch.object(dnt,"request",return_value=(200,"application/json",json.dumps(data).encode())) as req:
            self.assertEqual(dnt.token_request({"grant_type":"refresh_token","refresh_token":REFRESH})["refresh_token"],REFRESH)
            url, body, hdr=req.call_args.args
            form=urllib.parse.parse_qs(body.decode())
            self.assertEqual(url,dnt.ORIGIN+"/oauth/token")
            self.assertEqual(form["resource"],[dnt.RESOURCE])
            self.assertEqual(form["client_id"],[dnt.CLIENT])

    def test_logout_revokes_then_removes(self):
        self.save(rec())
        with patch.object(dnt,"request",return_value=(500,"application/json",b"")):
            with self.assertRaises(dnt.CliError):
                self.cred.logout()
            self.assertTrue(self.cred.path.exists())
        with patch.object(dnt,"request",return_value=(200,"text/plain",b"")) as req:
            self.assertEqual(self.cred.logout(),{"authenticated":False,"revoked":True})
            self.assertEqual(req.call_args.args[0],dnt.ORIGIN+"/oauth/revoke")
        self.assertFalse(self.cred.path.exists())

    def test_login_pkce_and_issuer(self):
        browser_threads=[]
        def browser(url):
            query=urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            self.query=query
            callback=dnt.REDIRECT+"?"+urllib.parse.urlencode({"state":query["state"][0],"iss":dnt.ORIGIN,"code":"synthetic-code"})
            def deliver():
                # A wrong state must not consume the listener's one valid response.
                try:
                    urllib.request.urlopen(callback.replace(query["state"][0],"wrong-state"),timeout=3)
                except urllib.error.HTTPError as err:
                    assert err.code==400
                urllib.request.urlopen(callback,timeout=3).read()
            t=threading.Thread(target=deliver);t.start();browser_threads.append(t)
        with patch.object(dnt.webbrowser,"open",side_effect=browser), patch.object(dnt,"token_request",return_value=rec()) as call, contextlib.redirect_stderr(io.StringIO()):
            self.assertTrue(self.cred.login()["authenticated"])
            self.assertEqual(self.query["code_challenge_method"],["S256"])
            sent=call.call_args.args[0]
            challenge=dnt.base64.urlsafe_b64encode(dnt.hashlib.sha256(sent["code_verifier"].encode()).digest()).decode().rstrip("=")
            self.assertEqual(self.query["code_challenge"],[challenge])
            self.assertEqual(sent["redirect_uri"],dnt.REDIRECT)
            self.assertEqual(sent["code"],"synthetic-code")
        for t in browser_threads: t.join(timeout=5)
        self.assertEqual(self.cred.usable(),ACCESS)

    def test_catalog_pagination_and_headers(self):
        def fake_request(url, raw, hdr):
            self.assertEqual(url,dnt.RESOURCE)
            self.assertEqual(hdr["MCP-Protocol-Version"],dnt.PROTOCOL)
            self.assertIn("text/event-stream",hdr["Accept"])
            body=json.loads(raw)
            if body["method"]=="notifications/initialized":
                self.assertNotIn("id",body)
                return 202,"application/json",b""
            if body["method"]=="initialize":
                result={"protocolVersion":dnt.PROTOCOL}
            elif body["params"].get("cursor")=="page2":
                result={"tools":[{"name":"tool2"}]}
            else:
                result={"tools":[{"name":"tool1"}],"nextCursor":"page2"}
            return 200,"application/json",json.dumps({"jsonrpc":"2.0","id":body["id"],"result":result}).encode()
        with patch.object(dnt,"request",side_effect=fake_request):
            self.assertEqual([x["name"] for x in dnt.catalog()],["tool1","tool2"])

    def test_write_attribution_and_no_replay(self):
        write={"name":"mutate","annotations":{"readOnlyHint":False},"inputSchema":{"properties":{"agentName":{}}}}
        self.save(rec())
        with patch.object(dnt,"catalog",return_value=[write]),patch.object(dnt,"initialize"),patch.object(dnt,"rpc",side_effect=dnt.Unauthorized()) as rpc:
            with self.assertRaises(dnt.Unauthorized):
                dnt.invoke("mutate",{"id":"fixture"},"Codex",self.cred)
            rpc.assert_called_once_with("tools/call",{"name":"mutate","arguments":{"id":"fixture","agentName":"Codex"}},ACCESS)

    def test_read_refresh_replays_once(self):
        tool={"name":"read","annotations":{"readOnlyHint":True}}
        self.save(rec())
        with patch.object(dnt,"catalog",return_value=[tool]),patch.object(dnt,"initialize"),patch.object(dnt,"rpc",side_effect=[dnt.Unauthorized(),{"structuredContent":{"result":{"ok":True}}}]) as rpc,patch.object(dnt,"token_request",return_value=rec(NEW_ACCESS, NEW_REFRESH)) as refresh:
            self.assertEqual(dnt.invoke("read",{},"Codex",self.cred),{"ok":True})
            self.assertEqual(rpc.call_count,2)
            refresh.assert_called_once()

    def test_cli_entry_json_arguments_and_output(self):
        read={"name":"get_identity","annotations":{"readOnlyHint":True}}
        self.save(rec())
        with patch.object(dnt,"config_dir",return_value=self.cred.dir),patch.object(dnt,"catalog",return_value=[read]),patch.object(dnt,"initialize"),patch.object(dnt,"rpc",return_value={"structuredContent":{"result":{"principal":"cognito:fixture"}}}),contextlib.redirect_stdout(io.StringIO()) as stdout:
            self.assertEqual(dnt.main(["call","get_identity","--json","{}"]),0)
            self.assertEqual(json.loads(stdout.getvalue()),{"principal":"cognito:fixture"})

if __name__ == "__main__":
    unittest.main(verbosity=2)
