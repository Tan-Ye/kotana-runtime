// Tauri 原生入口；窗口、托盘和 JSONL 转发位于 lib.rs。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    kotana_web_console_lib::run();
}
