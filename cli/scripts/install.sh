#!/bin/bash
set -e

INSTALL_DIR="${DENV_INSTALL_DIR:-$HOME/.denv/bin}"
BINARY_NAME="denv"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Installing DenV CLI to $INSTALL_DIR..."

mkdir -p "$INSTALL_DIR"

if [ -f "$SOURCE_DIR/bin/denv-linux-x64" ]; then
    PLATFORM_BINARY="$SOURCE_DIR/bin/denv-linux-$(uname -m)"
    if [ ! -f "$PLATFORM_BINARY" ]; then
        PLATFORM_BINARY="$SOURCE_DIR/bin/denv-linux-x64"
    fi
elif [ -f "$SOURCE_DIR/bin/denv-macos-x64" ]; then
    PLATFORM_BINARY="$SOURCE_DIR/bin/denv-macos-$(uname -m)"
    if [ ! -f "$PLATFORM_BINARY" ]; then
        PLATFORM_BINARY="$SOURCE_DIR/bin/denv-macos-x64"
    fi
else
    PLATFORM_BINARY="$SOURCE_DIR/index.ts"
fi

if [[ "$PLATFORM_BINARY" == *.ts ]]; then
    cp "$SOURCE_DIR/index.ts" "$INSTALL_DIR/$BINARY_NAME"
    chmod +x "$INSTALL_DIR/$BINARY_NAME"
    echo "Note: Running from source. Ensure Bun is installed: https://bun.sh"
else
    cp "$PLATFORM_BINARY" "$INSTALL_DIR/$BINARY_NAME"
    chmod +x "$INSTALL_DIR/$BINARY_NAME"
fi

SHELL_RC=""
if [ -n "$BASH_VERSION" ]; then
    if [ -f "$HOME/.bashrc" ]; then
        SHELL_RC="$HOME/.bashrc"
    elif [ -f "$HOME/.bash_profile" ]; then
        SHELL_RC="$HOME/.bash_profile"
    fi
elif [ -n "$ZSH_VERSION" ]; then
    SHELL_RC="$HOME/.zshrc"
fi

if [ -n "$SHELL_RC" ]; then
    if ! grep -q "$INSTALL_DIR" "$SHELL_RC" 2>/dev/null; then
        echo "" >> "$SHELL_RC"
        echo "# DenV CLI" >> "$SHELL_RC"
        echo "export PATH=\"$INSTALL_DIR:\$PATH\"" >> "$SHELL_RC"
        echo "Added $INSTALL_DIR to PATH in $SHELL_RC"
        echo "Please restart your shell or run: source $SHELL_RC"
    else
        echo "$INSTALL_DIR already in PATH"
    fi
else
    echo "Could not detect shell RC file. Please add manually:"
    echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
fi

echo ""
echo "Installation complete!"
echo "Run 'denv --version' to verify."
echo ""
echo "To enable shell completion, run:"
echo "  denv completion install"
