# Contributing

## Development setup

- Rust via rustup; the toolchain is pinned in `rust-toolchain.toml`.
- Node.js from `.nvmrc` and pnpm from `rust-srec/frontend/package.json` for the Web UI.

Run Rust commands from this directory (`src/`):

```bash
cargo fmt --all
cargo build --locked
cargo clippy --locked -p <package> --all-targets -- -D warnings
cargo test --locked -p <package>
```

The backend end-to-end suite starts the server in-process and drives it over HTTP without network
access: `cargo test --locked -p rust-srec --test e2e`.

The Web UI is in `rust-srec/frontend`:

```bash
pnpm -C rust-srec/frontend install --frozen-lockfile
pnpm -C rust-srec/frontend lint
pnpm -C rust-srec/frontend fmt:check
pnpm -C rust-srec/frontend test
pnpm -C rust-srec/frontend build
```

## Reporting bugs

Please avoid sharing secrets. Redact tokens, cookies, stream keys, private URLs, and personal data
from logs and configuration. Include expected vs actual behavior, minimal reproduction steps, and
your OS, architecture, and Rust version when you can.
