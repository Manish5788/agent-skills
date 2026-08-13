# sdd-cache-common.sh — shared helpers for the sdd-cache hooks.
#
# Sourced by sdd-cache-pre.sh and sdd-cache-post.sh; not executable on its own.
# Keep this file next to the hook scripts — they source it relative to their
# own location.
#
# Provides:
#   SDD_CACHE_DIR           — the cache directory path
#   sdd_cache_require_deps  — exit 0 (skip the hook) if jq/curl/sha256 missing
#   sdd_cache_read_input    — set INPUT from stdin ("{}" on a TTY)
#   dbg                     — debug logging, tagged with $SDD_CACHE_LOG_TAG
#   hash_key                — sha256(arg), truncated to 128 bits

SDD_CACHE_DIR="${CLAUDE_PROJECT_DIR:-$PWD}/.claude/sdd-cache"

# Graceful degradation: if any dependency is missing, let the fetch through.
sdd_cache_require_deps() {
  command -v jq   >/dev/null 2>&1 || exit 0
  command -v curl >/dev/null 2>&1 || exit 0
  command -v shasum >/dev/null 2>&1 || command -v sha256sum >/dev/null 2>&1 || exit 0
}

sdd_cache_read_input() {
  if [ -t 0 ]; then INPUT="{}"; else INPUT=$(cat); fi
}

# Debug logging: active when SDD_CACHE_DEBUG=1 is set, or when a sentinel
# file exists at .claude/sdd-cache/.debug. Toggle with `touch` / `rm`.
# Each hook sets SDD_CACHE_LOG_TAG so its entries are distinguishable in
# the shared log.
dbg() {
  [ "${SDD_CACHE_DEBUG:-0}" = "1" ] || [ -f "$SDD_CACHE_DIR/.debug" ] || return 0
  mkdir -p "$SDD_CACHE_DIR"
  printf '%s %s %s\n' "$(date -u +%FT%TZ)" "$SDD_CACHE_LOG_TAG" "$*" >> "$SDD_CACHE_DIR/.debug.log"
}

# Cache key is sha256(URL), truncated to 128 bits.
hash_key() {
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$1" | shasum -a 256 | cut -c1-32
  else
    printf '%s' "$1" | sha256sum | cut -c1-32
  fi
}
