mod remote;
mod server;
mod wire;

fn main() {
    if server::run().is_err() {
        eprintln!("Ошибка протокола Commander");
        std::process::exit(1);
    }
}
