fn main() {
    tauri_build::build();
    compile_widget_reload();
}

fn compile_widget_reload() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=macos-widget/reload_timelines.swift");
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        other => panic!("unsupported macOS arch for widget reload: {other:?}"),
    };
    let sdk = std::process::Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .expect("xcrun sdk");
    assert!(sdk.status.success(), "xcrun could not resolve the macOS SDK");
    let sdk_path = String::from_utf8(sdk.stdout).expect("sdk path").trim().to_string();
    let lib = format!("{out_dir}/libjuejin_widget_reload.a");
    let status = std::process::Command::new("swiftc")
        .args([
            "-emit-library",
            "-static",
            "-parse-as-library",
            "-O",
            "-target",
            &format!("{arch}-apple-macos12.0"),
            "-sdk",
            &sdk_path,
            "-framework",
            "WidgetKit",
            "-o",
            &lib,
            "macos-widget/reload_timelines.swift",
        ])
        .status()
        .expect("swiftc widget reload");
    assert!(status.success(), "failed to compile widget reload shim");
    println!("cargo:rustc-link-search=native={out_dir}");
    println!("cargo:rustc-link-lib=static=juejin_widget_reload");
    println!("cargo:rustc-link-lib=framework=WidgetKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    // The Swift shim uses the OS runtime. Do not bake an Xcode toolchain rpath
    // into the shipped app.
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=dylib=swiftCore");
}
