// Tauri 原生入口；具体命令和状态管理位于 lib.rs。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    kotana_lib::run();
}
