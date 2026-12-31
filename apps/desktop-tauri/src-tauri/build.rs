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
    // into the shipped app. Compatibility archives are static and live in the
    // Xcode toolchain, which Tauri's -nodefaultlibs link does not search.
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=dylib=swiftCore");
    let toolchain_swift = swift_toolchain_macos_lib_dir();
    println!("cargo:rustc-link-search=native={toolchain_swift}");
    for name in ["swiftCompatibility56", "swiftCompatibilityPacks"] {
        let archive = std::path::Path::new(&toolchain_swift).join(format!("lib{name}.a"));
        if archive.is_file() {
            println!("cargo:rustc-link-lib=static={name}");
        }
    }
}

fn swift_toolchain_macos_lib_dir() -> String {
    let swiftc = std::process::Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .expect("xcrun swiftc");
    assert!(swiftc.status.success(), "xcrun could not find swiftc");
    let swiftc_path = String::from_utf8(swiftc.stdout).expect("swiftc path");
    let lib_dir = std::path::Path::new(swiftc_path.trim())
        .parent()
        .and_then(|bin| bin.parent())
        .map(|usr| usr.join("lib/swift/macosx"))
        .expect("swiftc path should be inside the Xcode toolchain");
    let compat = lib_dir.join("libswiftCompatibility56.a");
    assert!(
        compat.is_file(),
        "missing Swift compatibility archive at {}",
        compat.display()
    );
    lib_dir.to_string_lossy().into_owned()
}
