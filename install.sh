#!/bin/sh
# Build opencode-prompt-recall from source and add it to ~/.config/opencode.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/tharant/opencode-prompt-recall/main/install.sh | sh
#
# Environment:
#   PROMPT_RECALL_DIR          install directory (default: ${XDG_DATA_HOME:-~/.local/share}/opencode-prompt-recall)
#   PROMPT_RECALL_REF          git branch or tag (default: main)
#   PROMPT_RECALL_REPO         git URL (default: https://github.com/tharant/opencode-prompt-recall.git)
#   PROMPT_RECALL_CONFIG_DIR   OpenCode config directory (default: ${XDG_CONFIG_HOME:-~/.config}/opencode)
#   PROMPT_RECALL_DISABLE_KEYBIND=1  leave session.rename on ctrl+r

set -eu

REPO="${PROMPT_RECALL_REPO:-https://github.com/tharant/opencode-prompt-recall.git}"
REF="${PROMPT_RECALL_REF:-main}"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
INSTALL_DIR="${PROMPT_RECALL_DIR:-$DATA_DIR/opencode-prompt-recall}"
CONFIG_DIR="${PROMPT_RECALL_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"

fail() {
  echo "error: $*" >&2
  exit 1
}

command -v git >/dev/null 2>&1 || fail "git is required"
command -v node >/dev/null 2>&1 || fail "Node.js is required"
command -v npm >/dev/null 2>&1 || fail "npm is required"

node -e 'const [a, b] = process.versions.node.split(".").map(Number); if (a < 20 || (a === 20 && b < 19)) process.exit(1)' ||
  fail "Node.js 20.19 or newer is required (Node 24 recommended)"

if [ -d "$INSTALL_DIR/.git" ]; then
  origin="$(git -C "$INSTALL_DIR" remote get-url origin 2>/dev/null || true)"
  [ "$origin" = "$REPO" ] ||
    fail "$INSTALL_DIR is a git checkout of '$origin', not '$REPO'; move it or set PROMPT_RECALL_DIR"
  echo "Updating $INSTALL_DIR ($REF)"
  git -C "$INSTALL_DIR" fetch --depth 1 origin "$REF"
  git -C "$INSTALL_DIR" checkout --detach FETCH_HEAD
elif [ -e "$INSTALL_DIR" ]; then
  fail "$INSTALL_DIR exists but is not a git checkout; move it or set PROMPT_RECALL_DIR"
else
  echo "Cloning $REPO ($REF) into $INSTALL_DIR"
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone --depth 1 --branch "$REF" "$REPO" "$INSTALL_DIR"
fi

echo "Installing dependencies and building the Desktop bundle"
(
  cd "$INSTALL_DIR"
  npm ci --no-audit --no-fund
  npm run build
)

PROMPT_RECALL_DIR="$INSTALL_DIR" PROMPT_RECALL_CONFIG_DIR="$CONFIG_DIR" \
  node "$INSTALL_DIR/scripts/configure.mjs"
