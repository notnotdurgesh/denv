# DenV CLI

This package builds the `denv` command-line tool.

## Local Development Install (Bun)

```bash
cd cli
bun install
bun link
```

Verify:

```bash
denv --help
```

## Common CLI Commands

```bash
denv login
denv whoami
denv use <project-key>
denv pull --env dev
denv run --env dev -- bun run dev
denv logout
```

## Building Standalone Binaries

The CLI is compiled into standalone native executables using Bun’s `--compile`.

Build per platform:

```bash
cd cli

# macOS
bun run compile:darwin-arm64
bun run compile:darwin-x64

# Linux
bun run compile:linux-x64
bun run compile:linux-arm64

# Windows
bun run compile:windows-x64
```

### Linux Baseline Builds (Recommended)

Baseline targets are more broadly compatible across Linux distributions.

```bash
cd cli
bun run compile:linux-x64:baseline
bun run compile:linux-arm64:baseline
```

Or build everything (baseline Linux + macOS):

```bash
cd cli
bun run compile:all:baseline
```

## Packaging Release Assets (tar.xz + SHA256SUMS)

This creates GitHub Releases-friendly assets under `cli/release/`.

```bash
cd cli

# 1) Build the binaries first
bun run compile:all:baseline

# 2) Package into tarballs + checksums
bun run release:assets
```

Output:

- `cli/release/denv-<os>-<arch>.tar.xz` (contains a single `denv` binary)
- `cli/release/denv-windows-x64.zip` (contains `denv.exe`)
- `cli/release/SHA256SUMS.txt`

## Git Hygiene

Do not commit build artifacts. Add these paths to gitignore:

- `cli/bin/`
- `cli/release/`
