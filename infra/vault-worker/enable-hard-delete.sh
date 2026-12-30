#!/usr/bin/env bash
# Run on the Vault operator host using its existing authenticated Vault CLI.
set -euo pipefail
export LC_ALL=C
(( $# > 0 )) || { echo "Usage: $0 PROJECT [PROJECT ...]" >&2; exit 2; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for project in "$@"; do
  [[ "$project" =~ ^[A-Z][A-Z0-9]{1,9}$ ]] || exit 2
  mount="dnt-${project,,}"
  policy="$mount-bridge"
  vault policy read "$policy" > "$work/current"
  test -s "$work/current"
  # Only UUID-leading paths receive delete. Reserved __ names retain the
  # production policy's existing permissions.
  for prefix in {0..9} a b c d e f; do
    printf 'path "%s/metadata/%s*" { capabilities = ["read", "delete"] }\n' "$mount" "$prefix"
  done > "$work/additions"
  if grep -Fqx "# DNT UUID hard deletion v1" "$work/current"; then
    while IFS= read -r rule; do grep -Fqx "$rule" "$work/current"; done < "$work/additions"
    continue
  fi
  { cat "$work/current"; echo; echo "# DNT UUID hard deletion v1"; cat "$work/additions"; } > "$work/updated"
  vault policy write "$policy" "$work/updated"
done
