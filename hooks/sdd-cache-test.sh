#!/bin/bash
# sdd-cache-test.sh — Tests for the sdd-cache WebFetch hooks
#
# Exercises hooks/sdd-cache-pre.sh and hooks/sdd-cache-post.sh end-to-end
# with a stubbed `curl` on PATH, so no network access is needed.
# Run: bash hooks/sdd-cache-test.sh

set -euo pipefail

PASS=0 FAIL=0
TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT

PRE_HOOK="hooks/sdd-cache-pre.sh"
POST_HOOK="hooks/sdd-cache-post.sh"

# The hooks gracefully no-op without jq; these tests need the real behavior.
if ! command -v jq >/dev/null 2>&1; then
  printf 'SKIP: jq not available, sdd-cache tests need it\n'
  exit 0
fi

# ── curl stub ─────────────────────────────────────────────────────────────
# The pre hook calls `curl -sI -o /dev/null -w "%{http_code}" …` (wants a
# status code); the post hook calls `curl -sI -L …` (wants raw headers).
# The stub keys off `-w`: print $STUB_STATUS for the pre hook, otherwise cat
# $STUB_HEADERS_FILE for the post hook. All invocations append their args to
# $STUB_LOG so tests can assert on conditional request headers.
STUB_BIN="$TMPDIR/bin"
mkdir -p "$STUB_BIN"
cat > "$STUB_BIN/curl" <<'EOF'
#!/bin/bash
printf '%s\n' "$*" >> "${STUB_LOG:-/dev/null}"
for arg in "$@"; do
  if [ "$arg" = "-w" ]; then
    printf '%s' "${STUB_STATUS:-200}"
    exit 0
  fi
done
[ -n "${STUB_HEADERS_FILE:-}" ] && cat "$STUB_HEADERS_FILE"
exit 0
EOF
chmod +x "$STUB_BIN/curl"
export PATH="$STUB_BIN:$PATH"
export STUB_LOG="$TMPDIR/curl-args.log"

# Must match the hooks: sha256(URL), first 32 hex chars.
hash_key() {
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$1" | shasum -a 256 | cut -c1-32
  else
    printf '%s' "$1" | sha256sum | cut -c1-32
  fi
}

URL="https://example.com/docs"
KEY=$(hash_key "$URL")

reset_project() {
  export CLAUDE_PROJECT_DIR="$TMPDIR/project"
  rm -rf "$CLAUDE_PROJECT_DIR"
  mkdir -p "$CLAUDE_PROJECT_DIR"
  CACHE_DIR="$CLAUDE_PROJECT_DIR/.claude/sdd-cache"
  CACHE_FILE="$CACHE_DIR/$KEY.json"
  : > "$STUB_LOG"
}

write_cache_entry() {
  local etag="$1" last_mod="$2" content="$3"
  mkdir -p "$CACHE_DIR"
  jq -n \
    --arg url "$URL" --arg prompt "Summarize the docs" \
    --arg etag "$etag" --arg last_modified "$last_mod" \
    --arg content "$content" --argjson fetched_at 1700000000 \
    '{url: $url, prompt: $prompt, etag: $etag, last_modified: $last_modified, content: $content, fetched_at: $fetched_at}' \
    > "$CACHE_FILE"
}

pre_input() { printf '{"tool_input":{"url":"%s"}}' "$URL"; }
post_input() {
  printf '{"tool_input":{"url":"%s","prompt":"Summarize the docs"},"tool_response":%s}' "$URL" "$1"
}

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    PASS=$((PASS + 1))
    printf '  PASS: %s\n' "$label"
  else
    FAIL=$((FAIL + 1))
    printf '  FAIL: %s\n' "$label" >&2
    printf '    expected: %s\n' "$(printf '%s' "$expected" | cat -v)" >&2
    printf '    actual:   %s\n' "$(printf '%s' "$actual" | cat -v)" >&2
  fi
}

# ── Test 1: pre hook lets fetch through when input has no URL ─────────────
printf 'Test 1: pre hook without URL exits 0\n'
reset_project
rc=0
printf '{"tool_input":{}}' | bash "$PRE_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0 when no url" "0" "$rc"

# ── Test 2: pre hook lets fetch through on cache miss ─────────────────────
printf '\nTest 2: pre hook cache miss exits 0\n'
reset_project
rc=0
pre_input | bash "$PRE_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0 on cache miss" "0" "$rc"
assert_eq "no revalidation request on miss" "0" "$(grep -c . "$STUB_LOG" || true)"

# ── Test 3: pre hook bypasses entries without validators ──────────────────
printf '\nTest 3: pre hook bypasses cache entry with no validators\n'
reset_project
write_cache_entry "" "" "cached body"
rc=0
pre_input | STUB_STATUS=304 bash "$PRE_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0 when entry has no etag/last-modified" "0" "$rc"

# ── Test 4: pre hook serves cache on 304 ──────────────────────────────────
printf '\nTest 4: pre hook serves cached content on 304\n'
reset_project
write_cache_entry 'W/"abc123"' "Mon, 01 Jan 2024 00:00:00 GMT" "cached body text"
rc=0
stderr_out=$(pre_input | STUB_STATUS=304 bash "$PRE_HOOK" 2>&1 >/dev/null) || rc=$?
assert_eq "exit 2 on cache hit" "2" "$rc"
assert_eq "cached content served" "1" "$(printf '%s' "$stderr_out" | grep -c 'cached body text')"
assert_eq "original prompt surfaced" "1" "$(printf '%s' "$stderr_out" | grep -c 'Summarize the docs')"
assert_eq "If-None-Match sent" "1" "$(grep -c 'If-None-Match: W/"abc123"' "$STUB_LOG")"
assert_eq "If-Modified-Since sent" "1" "$(grep -c 'If-Modified-Since: Mon, 01 Jan 2024 00:00:00 GMT' "$STUB_LOG")"

# ── Test 5: pre hook lets fetch through when content changed ──────────────
printf '\nTest 5: pre hook exits 0 when origin returns 200\n'
reset_project
write_cache_entry 'W/"abc123"' "" "stale body"
rc=0
pre_input | STUB_STATUS=200 bash "$PRE_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0 when not 304" "0" "$rc"

# ── Test 6: pre hook bypasses 304 hit with empty content ──────────────────
printf '\nTest 6: pre hook bypasses empty cached content\n'
reset_project
write_cache_entry 'W/"abc123"' "" ""
rc=0
pre_input | STUB_STATUS=304 bash "$PRE_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0 when cached content empty" "0" "$rc"

# ── Test 7: post hook stores entry with validators ────────────────────────
printf '\nTest 7: post hook writes cache entry\n'
reset_project
printf 'HTTP/1.1 200 OK\nETag: W/"abc123"\nLast-Modified: Mon, 01 Jan 2024 00:00:00 GMT\n' > "$TMPDIR/headers.txt"
rc=0
post_input '{"result":"fetched page body","bytes":123,"code":200}' \
  | STUB_HEADERS_FILE="$TMPDIR/headers.txt" bash "$POST_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0" "0" "$rc"
assert_eq "cache file created" "1" "$([ -f "$CACHE_FILE" ] && echo 1 || echo 0)"
assert_eq "content stored" "fetched page body" "$(jq -r '.content' "$CACHE_FILE")"
assert_eq "etag stored" 'W/"abc123"' "$(jq -r '.etag' "$CACHE_FILE")"
assert_eq "last_modified stored" "Mon, 01 Jan 2024 00:00:00 GMT" "$(jq -r '.last_modified' "$CACHE_FILE")"
assert_eq "prompt stored" "Summarize the docs" "$(jq -r '.prompt' "$CACHE_FILE")"
assert_eq "url stored" "$URL" "$(jq -r '.url' "$CACHE_FILE")"

# ── Test 8: post hook handles string tool_response ────────────────────────
printf '\nTest 8: post hook accepts string tool_response\n'
reset_project
printf 'HTTP/1.1 200 OK\nETag: "xyz"\n' > "$TMPDIR/headers.txt"
post_input '"plain string body"' \
  | STUB_HEADERS_FILE="$TMPDIR/headers.txt" bash "$POST_HOOK" >/dev/null 2>&1 || true
assert_eq "content stored from string response" "plain string body" "$(jq -r '.content' "$CACHE_FILE")"

# ── Test 9: post hook skips caching without validators ────────────────────
printf '\nTest 9: post hook removes stale entry when origin has no validators\n'
reset_project
write_cache_entry 'W/"old"' "" "stale body"
printf 'HTTP/1.1 200 OK\nContent-Type: text/html\n' > "$TMPDIR/headers.txt"
rc=0
post_input '{"result":"new body"}' \
  | STUB_HEADERS_FILE="$TMPDIR/headers.txt" bash "$POST_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0" "0" "$rc"
assert_eq "stale entry removed" "0" "$([ -f "$CACHE_FILE" ] && echo 1 || echo 0)"

# ── Test 10: post hook uses final response headers on a redirect chain ────
printf '\nTest 10: post hook takes validators from the final redirect hop\n'
reset_project
printf 'HTTP/1.1 301 Moved Permanently\nETag: "intermediate"\nLocation: %s\n\nHTTP/1.1 200 OK\nETag: "final"\n' "$URL" > "$TMPDIR/headers.txt"
post_input '{"result":"redirected body"}' \
  | STUB_HEADERS_FILE="$TMPDIR/headers.txt" bash "$POST_HOOK" >/dev/null 2>&1 || true
assert_eq "etag from final hop" '"final"' "$(jq -r '.etag' "$CACHE_FILE")"

# ── Test 11: post hook exits cleanly when content can't be extracted ──────
printf '\nTest 11: post hook exits 0 on unknown tool_response shape\n'
reset_project
printf 'HTTP/1.1 200 OK\nETag: "xyz"\n' > "$TMPDIR/headers.txt"
rc=0
post_input '{"unexpected":"shape"}' \
  | STUB_HEADERS_FILE="$TMPDIR/headers.txt" bash "$POST_HOOK" >/dev/null 2>&1 || rc=$?
assert_eq "exit 0 on unknown shape" "0" "$rc"
assert_eq "no cache file written" "0" "$([ -f "$CACHE_FILE" ] && echo 1 || echo 0)"

# ── Test 12: post → pre round trip serves the stored body ─────────────────
printf '\nTest 12: post then pre round trip\n'
reset_project
printf 'HTTP/1.1 200 OK\nETag: W/"round-trip"\n' > "$TMPDIR/headers.txt"
post_input '{"result":"round trip body"}' \
  | STUB_HEADERS_FILE="$TMPDIR/headers.txt" bash "$POST_HOOK" >/dev/null 2>&1 || true
rc=0
stderr_out=$(pre_input | STUB_STATUS=304 bash "$PRE_HOOK" 2>&1 >/dev/null) || rc=$?
assert_eq "round trip exit 2" "2" "$rc"
assert_eq "round trip content served" "1" "$(printf '%s' "$stderr_out" | grep -c 'round trip body')"

# ── Summary ──────────────────────────────────────────────────────────────
printf '\n══════════════════════════════════════════\n'
printf 'Results: %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
