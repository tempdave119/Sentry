# Sentry backend workspace

Rust workspace for the Sentry backend service: REST/WebSocket API, recorder, pipeline, SQLite
storage, notification channels, and the Douyin platform plugin.

## Structure

- `rust-srec/` — service binary crate (`rust-srec`) and backend crates under `rust-srec/crates/`.
- `crates/` — protocols, containers, media/processing libraries and `platforms-parser` SDK.
- `rust-srec/frontend/` — Web UI (React + TanStack Router).

## Commands

Run from this directory:

```sh
cargo build --locked
cargo test --locked -p srec-api
cargo clippy --locked -p srec-api --all-targets -- -D warnings
cargo fmt --all -- --check
```

Frontend setup and checks are documented in `rust-srec/frontend/README.md`.

See the repository root `README.md` for Docker deployment and product overview, and `AGENTS.md`
for workspace conventions.
