//! 把托盘图标嵌入 exe，供 LoadIconW 直接使用。

fn main() {
    println!("cargo:rerun-if-changed=launcher.rc");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    let _ = embed_resource::compile("launcher.rc", embed_resource::NONE);
}
