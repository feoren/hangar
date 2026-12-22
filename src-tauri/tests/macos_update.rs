//! The macOS update path (ADR 0017): the updater plugin takes a signed `.app.tar.gz` and
//! replaces an installed bundle with it, and the new bundle still verifies and starts.
//!
//! Ignored by default: it needs a throwaway updater key with the password `update-test`, whose
//! path is in `HANGAR_TEST_UPDATE_KEY`, and pnpm for the Tauri signer (`.github/workflows/ci.yml`, job
//! `check`). The bundles are small stand-ins around `hangar-send`, so the test covers the
//! plugin's verify and swap, not Hangar's own window or its relaunch.
#![cfg(target_os = "macos")]

use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use tauri_plugin_updater::UpdaterExt as _;

const NEW_VERSION: &str = "9.9.9";
/// Of the key made for one CI run (ci.yml); it protects nothing.
const KEY_PASSWORD: &str = "update-test";

fn run(command: &mut Command) -> String {
    let output = command.output().expect("start a tool");
    assert!(
        output.status.success(),
        "{command:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

/// An ad hoc signed bundle whose `Contents/Resources/marker` says which one it is.
fn make_app(app: &Path, marker: &str) {
    let contents = app.join("Contents");
    fs::create_dir_all(contents.join("MacOS")).unwrap();
    fs::create_dir_all(contents.join("Resources")).unwrap();
    fs::copy(
        env!("CARGO_BIN_EXE_hangar-send"),
        contents.join("MacOS/hangar"),
    )
    .unwrap();
    fs::write(contents.join("Resources/marker"), marker).unwrap();
    fs::write(
        contents.join("Info.plist"),
        r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>hangar</string>
  <key>CFBundleIdentifier</key><string>com.feoren.hangar.updatetest</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>"#,
    )
    .unwrap();
    run(Command::new("codesign")
        .args(["--force", "--sign", "-"])
        .arg(app));
}

/// Serves `latest.json` and the archive until the test process ends; answers the base address.
fn serve(archive: Vec<u8>, signature: String) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let platform =
        serde_json::json!({ "url": format!("{base}/app.tar.gz"), "signature": signature });
    let manifest = serde_json::json!({
        "version": NEW_VERSION,
        "platforms": { "darwin-aarch64": platform, "darwin-x86_64": platform },
    })
    .to_string();
    let files = Arc::new((manifest.into_bytes(), archive));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let files = Arc::clone(&files);
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream);
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let mut header = String::new();
                while reader.read_line(&mut header).unwrap() > 2 {
                    header.clear();
                }
                let body = if request.contains("/app.tar.gz") {
                    &files.1
                } else {
                    &files.0
                };
                let mut stream = reader.into_inner();
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(body).unwrap();
            });
        }
    });
    base
}

#[test]
#[ignore = "needs a throwaway updater key and pnpm (ci.yml)"]
fn a_signed_archive_replaces_the_installed_app() {
    let key = PathBuf::from(
        std::env::var_os("HANGAR_TEST_UPDATE_KEY").expect("HANGAR_TEST_UPDATE_KEY names the key"),
    );
    let pubkey = fs::read_to_string(format!("{}.pub", key.display())).unwrap();

    let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join("macos-update");
    let _ = fs::remove_dir_all(&root);
    let installed = root.join("installed/Hangar.app");
    make_app(&installed, "old");
    make_app(&root.join("next/Hangar.app"), "new");
    let archive = root.join("app.tar.gz");
    run(Command::new("tar")
        .env("COPYFILE_DISABLE", "1")
        .arg("-C")
        .arg(root.join("next"))
        .arg("-czf")
        .arg(&archive)
        .arg("Hangar.app"));
    run(Command::new("pnpm")
        // package.json, and with it the Tauri CLI, is in the repository root.
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))
        .args([
            "tauri",
            "signer",
            "sign",
            "--app-version",
            NEW_VERSION,
            "-p",
            KEY_PASSWORD,
        ])
        .arg("-f")
        .arg(&key)
        .arg(&archive));
    let signature = fs::read_to_string(root.join("app.tar.gz.sig")).unwrap();
    let base = serve(fs::read(&archive).unwrap(), signature.trim().to_owned());

    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".to_owned(),
        serde_json::json!({
            "pubkey": pubkey.trim(),
            "requireSignedVersion": true,
            // Loopback only, in this test only.
            "dangerousInsecureTransportProtocol": true,
        }),
    );
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .executable_path(installed.join("Contents/MacOS/hangar"))
        .endpoints(vec![format!("{base}/latest.json").parse().unwrap()])
        .unwrap()
        .build()
        .unwrap();
    tauri::async_runtime::block_on(async {
        let update = updater.check().await.unwrap().expect("an update on offer");
        update.download_and_install(|_, _| {}, || {}).await.unwrap();
    });

    let marker = fs::read_to_string(installed.join("Contents/Resources/marker")).unwrap();
    assert_eq!(marker, "new");
    run(Command::new("codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&installed));
    let usage = Command::new(installed.join("Contents/MacOS/hangar"))
        .output()
        .expect("the new app starts");
    let printed = [usage.stdout, usage.stderr].concat();
    assert!(String::from_utf8_lossy(&printed).contains("Usage: hangar-send"));
}
