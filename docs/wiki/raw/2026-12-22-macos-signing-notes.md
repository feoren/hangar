# Reading notes: what a signed macOS release still needs (2026-12-22)

Nothing was built or run on a Mac.

## Tauri bundler and signer (tauri `dev` branch, read 2026-12-22)
- `crates/tauri-bundler/src/bundle/macos/app.rs`: every binary the bundler places in
  `Contents/MacOS` is signed, then the `.app`; notarization runs after signing.
- `crates/tauri-macos-sign/src/lib.rs`: `notarize()` staples the app with `xcrun stapler staple`
  and ignores the command's exit status.
- `crates/tauri-bundler/src/bundle/macos/dmg/mod.rs`: the `.dmg` is signed unless the identity is
  `-`; it is neither notarized nor stapled.

## tauri-plugin-updater 2.14.1 (local source, `src/updater.rs`)
- macOS `install_inner` extracts next to the app's volume, then swaps the bundles with
  `renamex_np`/`rename`; on a permission error it asks for an administrator through AppleScript.
  A read-only volume is not a permission error and makes the install fail.

## Apple
- https://developer.apple.com/support/enrollment/ : 99 USD per membership year; no stated review
  time; confirmation expected within 24 hours of the purchase; individuals need an Apple Account
  with two-factor authentication.
- https://developer.apple.com/help/account/certificates/create-developer-id-certificates/ : the
  Account Holder creates "Developer ID Application" certificates from an uploaded
  certificate signing request.
- https://support.apple.com/de-de/102445 : German button "Dennoch öffnen" under "Datenschutz &
  Sicherheit".
