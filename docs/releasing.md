# Releasing

## One-time setup

Run `scripts/release-keygen.sh`. It writes the public key into `packages/core/src/release-key.ts` and prints the `gh secret set` command that stores the private key as the `LEWDEV_RELEASE_SIGNING_KEY` secret of the `release` environment. Back that key up: installed copies only accept updates it signed.

## Each release

1. Bump the version in `package.json`, `apps/tui/package.json` and `packages/core/package.json`, run `bun run check`, commit, push `main` and wait for CI (Linux, Windows and macOS).
2. Push an annotated tag whose message is the release title:

   ```sh
   git tag -a vX.Y.Z -m "vX.Y.Z: <what changed>"
   git push origin vX.Y.Z
   ```

3. The release workflow checks that the tag matches the package version, then builds and smoke-tests the Linux, macOS and Windows x64 binaries and the sandbox companion (`lewdev-sandbox-linux-amd64` and `-arm64`, after `go vet` and `go test`). It signs `SHA256SUMS` and uploads everything to a **draft** release.
4. Download the draft and check it: nine files (five binaries, two companions, `SHA256SUMS`, `SHA256SUMS.sig`), `sha256sum -c SHA256SUMS` passes, and the signature verifies. lewdev installs the companion from its own version's release, so it must be there.
5. Publish it with the written notes:

   ```sh
   gh release edit vX.Y.Z --title "vX.Y.Z: …" --notes-file notes.md --draft=false --latest
   ```

Never move or delete the tag of a published release, and never replace its files. Fix forward with the next patch release.

## Official plugins

Official plugins are released separately from lewdev, to the rolling `plugins` release. Bump a plugin's version in its `lewdev-plugin.json` and `package.json`, then run the **Plugins** workflow (Actions → Plugins → Run workflow). It builds and packs every plugin, merges the new versions into the published `index.json` (a version already published with different contents is refused), signs the index with the same `LEWDEV_RELEASE_SIGNING_KEY`, and uploads the archives, `index.json` and `index.json.sig`. Older versions stay listed, so `lewdev plugin rollback` keeps working.
