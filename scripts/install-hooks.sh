#!/bin/sh
# Installs the pre-push hook that runs the repository check (`npm run check`).
set -eu
common_dir=$(git rev-parse --git-common-dir)
hook="$common_dir/hooks/pre-push"
mkdir -p "$common_dir/hooks"
cat > "$hook" <<'HOOK'
#!/bin/sh
root=$(git rev-parse --show-toplevel) || exit 1
cd "$root" && exec npm run check
HOOK
chmod +x "$hook"
echo "Installed $hook"
