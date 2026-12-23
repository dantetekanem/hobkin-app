fn main() {
    // The icons are read into the binary when it compiles, and cargo does not track them by itself, so a new icon
    // waited for an unrelated Rust change before the app showed it.
    println!("cargo:rerun-if-changed=icons");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/screen_capture_macos.m");
        cc::Build::new()
            .file("src/screen_capture_macos.m")
            .flag("-fobjc-arc")
            .flag("-Wno-deprecated-declarations")
            .compile("hobkin_screen_capture_macos");
        println!("cargo:rustc-link-lib=framework=ScreenCaptureKit");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=AppKit");
        if let Ok(output) = std::process::Command::new("clang")
            .arg("--print-resource-dir")
            .output()
        {
            if output.status.success() {
                let darwin = std::path::PathBuf::from(
                    String::from_utf8_lossy(&output.stdout).trim(),
                )
                .join("lib")
                .join("darwin");
                if darwin.join("libclang_rt.osx.a").is_file() {
                    println!("cargo:rustc-link-search=native={}", darwin.display());
                    println!("cargo:rustc-link-lib=static=clang_rt.osx");
                }
            }
        }
    }

    tauri_build::build()
}
