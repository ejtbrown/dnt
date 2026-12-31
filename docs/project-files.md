# Project Files

Use the Files section in a project to store private shared files: reels, images, documents, test artifacts and other binary objects. Project roles are hierarchical **for files**: Users may list, upload, read, replace, rename, delete and restore User files; Maintainers inherit those permissions and may access Maintainer files; Administrators also have access to Administrator files. This does not alter ticket/document permissions or grant public sharing. Roles are checked against current project membership and enrolled bot status on each operation.

Each project has a logical relative path namespace per role. Files and versions have independent UUIDs; paths can be renamed within a tier without invalidating immutable links. A stable link is `/f/{project}/{fileId}/{versionId}`, requiring DNT authentication. Copy it rather than the ephemeral S3 URL. A replacement creates a new immutable version; old links continue to refer to the original bytes. All file versions become inaccessible when a file is deleted. Trash retains data for recovery until explicitly permanently deleted, and all stored versions count toward quota. Restore requires the original role path to be unoccupied. Permanently deleting a file requires separate confirmation and may be resumed after failure; each successfully removed version returns its bytes to the project quota. Project deletion does not physically erase files; retained records become inaccessible.

## Direct transfer

- Defaults: 512 MiB per file, 20 GiB per project including retained versions and outstanding reservations. Optional deployment config `fileMaxBytes` (up to 512 MiB) and `fileProjectQuotaBytes` change these bounds. A file must be nonempty. Current metadata responses do not expose quota usage broken down by tier.
- In the dedicated private SSE-S3 bucket, actual keys are under `staging/{project}/{user|maintainer|admin}/{fileId}/{versionId}` and `objects/{project}/{user|maintainer|admin}/{fileId}/{versionId}`. Arbitrary paths are never used as object keys.
- Begin an upload with normalized tier/path, exact byte size, lowercase hex SHA-256, media type, optional fileId for replacement, and unique idempotency key (retained for seven days; never intentionally replay a completed upload after that). The signed PUT is valid for 15 minutes and binds exact length, SHA-256 and `If-None-Match: *`; HTTP clients supply the returned headers unchanged and set Content-Length automatically from the file bytes. S3 validates the checksum, and a finalization operation checks source and destination size/full SHA-256 before the version becomes visible. The bytes bypass Lambda. Unfinished reservations expire; a bounded 15-minute garbage collection worker deletes only uncommitted destination objects after a grace interval, and S3 lifecycle removes staging objects after two days.
- Download requires current membership and a pinned file+version. HTTP POST to `/agent/v1/projects/{project}/files/{fileId}/versions/{versionId}/download` (IAM SigV4 to AgentApi) or `/api/v1/...` (Cognito human). It returns `fileId, versionId, filename, size, sha256, contentType, downloadUrl, expiresAt`. The URL is an object-specific private signed GET valid 5 minutes and served as an attachment, not inline active content. Existing signed links cannot be revoked before their short lifetime; new grants require current permission. Brokered social publishing can mint a 15-minute URL server-side for verified MP4 metadata only (video/mp4, no attachment override), without exposing it to a model.
- Upload, completion, rename, delete, restore and purge operations record attributed audit events without transfer credentials. Binary payloads and signed URLs must not be logged or pasted into chat.

## Installed DNT CLI

Existing CLI dynamically discovers tools. Example with Python (replace PROJECT, local path and tier as needed; do not print transfer URLs):

```python
import json, subprocess, urllib.request, uuid, hashlib, pathlib, mimetypes

project = "PROJECT"
local = pathlib.Path("reel.mp4")
data = local.read_bytes()
def call(tool, args):
    return json.loads(subprocess.check_output(
        ["dnt","call",tool,"--json",json.dumps(args)], text=True))
transfer = call("begin_file_upload", {
    "project":project, "idempotencyKey":str(uuid.uuid4()),
    "input":{"tier":"User","path":"reels/"+local.name,
             "size":len(data),"sha256":hashlib.sha256(data).hexdigest(),
             "contentType":mimetypes.guess_type(local)[0] or "application/octet-stream"}})
with urllib.request.urlopen(urllib.request.Request(
    transfer["uploadUrl"],data=data,headers=transfer["headers"],method="PUT")):
    pass
handle = {k:transfer[k] for k in ("fileId","versionId")}
version = call("complete_file_upload", {"project":project,**handle})
print(version["url"])  # stable authenticated link, not a bearer credential
download = call("download_file_version", {"project":project,**handle})
with urllib.request.urlopen(download["downloadUrl"]) as response:
    retrieved = response.read()
assert len(retrieved) == download["size"]
assert hashlib.sha256(retrieved).hexdigest() == download["sha256"]
```

For larger files, stream with a local HTTP client that knows the exact length and computes SHA-256 incrementally. To delete, call `get_project_file` for current integer `version`, then `delete_project_file` with `expectedVersion`. Trash is listed via `list_deleted_files`; restore uses `restore_project_file`. After explicit confirmation, `purge_project_file` accepts the tombstone version and returns `purged:false, version:<n>` until all immutable versions are deleted. Repeat using returned version until `purged:true`.
