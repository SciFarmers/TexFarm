fn main() {
    println!("cargo:rerun-if-changed=guide"); // it is inside the program
    tauri_build::build()
}
