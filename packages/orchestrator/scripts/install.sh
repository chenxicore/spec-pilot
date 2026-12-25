#!/bin/sh
# Verify the adjacent .sha256 before unpacking. Run this script from the extracted bundle.
set -eu
umask 077
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' ||
  { echo 'Node.js >= 22.13 required' >&2; exit 1; }
src=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
base="$HOME/.local/share/specpilot-host"
bin="$HOME/.local/bin"
mkdir -p "$base" "$bin"
for path in "$base" "$bin" "$base/current" "$bin/specpilot"; do
  if [ -L "$path" ]; then echo "Refusing symlink: $path" >&2; exit 1; fi
done
if [ -e "$base/current" ] || [ -e "$bin/specpilot" ]; then
  echo 'Existing installation: stop the service and move current and the CLI aside first.' >&2
  exit 1
fi
tmp=$(mktemp -d "$base/.install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
cd "$src"
cp -R orchestrator ui cli skills specpilot-host.service "$tmp/"
chmod 755 "$tmp/cli/bin/specpilot.mjs"
mv "$tmp" "$base/current"
trap - EXIT
# Keep the server database separate from any desktop instance.
cat > "$bin/specpilot" <<'SCRIPT'
#!/bin/sh
set -eu
export SPECPILOT_DESKTOP_DATA_DIR="${SPECPILOT_DESKTOP_DATA_DIR:-$HOME/.local/share/specpilot-host}"
exec node "$HOME/.local/share/specpilot-host/current/cli/bin/specpilot.mjs" "$@"
SCRIPT
chmod 755 "$bin/specpilot"
cd "$base/current/orchestrator"
if [ "$(uname -s)" = Linux ]; then
  command -v bwrap >/dev/null || echo 'Required: bubblewrap with working user namespaces; serve will probe on startup.'
fi
node -e 'require("node-pty")' 2>/dev/null || echo 'Optional: node-pty not found; terminal disabled.'
node -e 'require("fs").accessSync(require("playwright").chromium.executablePath(),1)' 2>/dev/null ||
  echo 'Optional: browser checks require Playwright, Chromium and CJK fonts on the host.'
cat <<'NEXT'
export PATH="$HOME/.local/bin:$PATH"
specpilot serve --port 4318
# For systemd --user, edit box.ts.net and Node PATH in current/specpilot-host.service first:
mkdir -p ~/.config/systemd/user
cp ~/.local/share/specpilot-host/current/specpilot-host.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now specpilot-host
tailscale serve --bg http://127.0.0.1:4318
specpilot pair
NEXT
