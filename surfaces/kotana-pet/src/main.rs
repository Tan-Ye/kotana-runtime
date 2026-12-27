#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let code = kotana_pet_lib::run_cli(std::env::args().skip(1));
    std::process::exit(code);
}
