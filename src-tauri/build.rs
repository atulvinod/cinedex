fn main() {
    let mut attributes = tauri_build::Attributes::new();
    // Embed the manifest ourselves for every target, including test binaries; without it
    // `cargo test` on Windows fails with STATUS_ENTRYPOINT_NOT_FOUND (comctl32 v6 missing).
    #[cfg(windows)]
    {
        attributes = attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
        let manifest = std::env::current_dir().unwrap().join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        println!("cargo:rustc-link-arg=/WX");
    }
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
