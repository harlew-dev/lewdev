#!/usr/bin/env bash
# Builds lewdev-sandbox for the sandboxes' architectures into
# ../dist/sandbox/lewdev-sandbox-linux-<arch>.
#
#   ./build.sh [VERSION]
set -euo pipefail

version="${1:-dev}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$here/../dist/sandbox"
mkdir -p "$out"

cd "$here"
for arch in amd64 arm64; do
	CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build \
		-trimpath \
		-ldflags "-s -w -X main.version=$version" \
		-o "$out/lewdev-sandbox-linux-$arch" \
		./cmd/lewdev-sandbox
	echo "$out/lewdev-sandbox-linux-$arch"
done
