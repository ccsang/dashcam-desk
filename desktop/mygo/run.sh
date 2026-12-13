#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
if [ "$(uname -s)" != Darwin ]; then
  printf '%s\n' 'MyGo 原型仅支持 macOS。' >&2
  exit 1
fi
cd "$root"
pnpm build:local
mkdir -p "$root/dist/local"
cd "$root/desktop/mygo"
go build -o "$root/dist/local/evidence-mygo" .
exec "$root/dist/local/evidence-mygo" -repo "$root" "$@"
