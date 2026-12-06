#!/usr/bin/env bash
# Installs Drive it on this Linux machine as a service that starts on boot.
# Run from the unpacked folder:  bash install.sh
# Safe to run again to update: your data/ folder and drive-it.env are kept.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/drive-it"
UNITS="$HOME/.config/systemd/user"

# 1. Node.js 22 or newer (older ones no longer get security fixes)
need_node=1
if command -v node >/dev/null; then
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] && need_node=0
fi
if [ $need_node = 1 ]; then
  if command -v apt-get >/dev/null; then
    echo "Installing Node.js 24..."
    curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
    sudo apt-get install -y nodejs
  else
    echo "Please install Node.js 22 or newer with your package manager, then run this again."; exit 1
  fi
fi
echo "Node $(node -v)"

# 2. Copy the app, keeping any existing data and settings
mkdir -p "$DEST"
if [ "$SRC" != "$DEST" ]; then
  tar -C "$SRC" --exclude=./data --exclude=./drive-it.env --exclude=./.git -cf - . | tar -C "$DEST" -xf -
  [ -f "$SRC/drive-it.env" ] && [ ! -f "$DEST/drive-it.env" ] && cp "$SRC/drive-it.env" "$DEST/drive-it.env"
fi
echo "App files in $DEST"
(cd "$DEST" && node --test test/drive.test.js >/dev/null 2>&1 && echo "Self-check passed") || echo "Self-check had a problem (node --test test/*.test.js shows it). Carrying on."

# 3. Start on boot
mkdir -p "$UNITS"
sed "s#%h/drive-it#$DEST#g" "$DEST/drive-it.service" > "$UNITS/drive-it.service"
systemctl --user daemon-reload
systemctl --user enable drive-it >/dev/null
systemctl --user restart drive-it
sudo loginctl enable-linger "$USER"
sleep 1
systemctl --user --no-pager status drive-it | head -5 || true

# 4. Next steps
if ! node -e "process.exit(Object.keys(require('$DEST/data/users.json').users||{}).length?0:1)" 2>/dev/null; then
  echo
  echo "Now add yourself (the first person added is the owner). No restart needed:"
  echo "  cd $DEST && node server.js add-user YOURNAME"
fi
echo
echo "Open http://localhost:8110 on this computer."
echo "For your phone away from home, see "Reach it from your phone" in README.md."
