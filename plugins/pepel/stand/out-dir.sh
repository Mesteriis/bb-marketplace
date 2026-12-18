# Sourced by build.sh and shoot.sh: resolves an output directory and refuses the
# ones that could clobber the repository. Nothing is created or deleted here.
# resolve_out_dir <path>   prints the absolute real path, or says why not and returns 2.
resolve_out_dir() {
  _path="$1"
  if [ -d "$_path" ]; then
    _real="$(cd "$_path" && pwd -P)"
  else
    _parent="$(dirname "$_path")"
    [ -d "$_parent" ] || { echo "refusing $_path: it does not exist and neither does its parent directory" >&2; return 2; }
    _real="$(cd "$_parent" && pwd -P)/$(basename "$_path")"
  fi
  _repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel 2>/dev/null || true)"
  if [ -n "$_repo" ]; then
    _repo="$(cd "$_repo" && pwd -P)"
    case "$_real/" in
      "$_repo"/*) echo "refusing $_path: it is the repository ($_repo) or inside it; pass a directory outside the repository" >&2; return 2;;
    esac
    case "$_repo/" in
      "$_real"/*) echo "refusing $_path: it contains the repository ($_repo); pass a dedicated directory outside it" >&2; return 2;;
    esac
  fi
  printf '%s\n' "$_real"
}
