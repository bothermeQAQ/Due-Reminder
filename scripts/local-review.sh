#!/bin/bash
# The app on this computer with made-up data, for checking by hand and for the browser tests.
# Uses its own database cluster, ports and mail folder. Nothing in .env is used and nothing leaves the computer.
#
#   scripts/local-review.sh start            build, seed and run (SKIP_BUILD=1 reuses the last build)
#   scripts/local-review.sh e2e [args]       desktop and mobile browser tests against it
#   scripts/local-review.sh ios [iphone|ipad]       build the app and open it signed in
#                                            WHO=admin, DR_TAB=calendar, DR_PAGE=chats, DR_DEMO=1, SKIP_BUILD=1
#   scripts/local-review.sh ios-test [iphone|ipad]  tap through chats and the calendar in the app, one device at a time
#                                            ONLY="testA testB" for some of them
#   scripts/local-review.sh stop             stop everything
#   scripts/local-review.sh clean            stop, delete the test data and the simulators it created
set -euo pipefail
cd "$(dirname "$0")/.."

WORK="$PWD/.data/review"
PORT="${REVIEW_PORT:-3107}"
PG_PORT="${REVIEW_PG_PORT:-55437}"
MAIL_PORT="${REVIEW_MAIL_PORT:-2537}"
BASE="http://127.0.0.1:$PORT"
DB=dr_review_test
PG_BIN="${PG_BIN:-/Applications/Postgres.app/Contents/Versions/latest/bin}"
[ -x "$PG_BIN/initdb" ] || PG_BIN="$(dirname "$(command -v initdb || echo /missing/initdb)")"

# Every name in .env is blanked first, so no real key, address or database reaches the test server.
for file in .env .env.local .env.production .env.production.local; do
  [ -f "$file" ] || continue
  while IFS= read -r name; do export "$name="; done < <(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=.*/\2/p' "$file")
done
mkdir -p "$WORK"
[ -f "$WORK/key" ] || openssl rand -base64 32 >"$WORK/key"
export DATABASE_URL="postgres://review@127.0.0.1:$PG_PORT/$DB" APP_URL="$BASE" CRON_SECRET=local-review
ENCRYPTION_KEY="$(cat "$WORK/key")"
export ENCRYPTION_KEY
export SIGNUP_AUDIENCE=school SMTP_HOST=127.0.0.1 SMTP_PORT="$MAIL_PORT" SMTP_IGNORE_TLS=true SMTP_FROM="Due Reminder <review@example.com>"
export SINK_PORT="$MAIL_PORT" E2E_MAIL_DIR="$WORK/mail" DEMO_RATE_LIMIT_PER_HOUR=200 PRIVACY_CONTACT=support@example.com NEXT_TELEMETRY_DISABLED=1

stop_one() {
  local file="${WORK:?}/${1:?}.pid" pid
  [ -f "$file" ] || return 0
  pid="$(cat "$file")"
  pkill -P "$pid" 2>/dev/null || true
  kill "$pid" 2>/dev/null || true
  rm -f "${WORK:?}/${1:?}.pid"
}
stop() {
  stop_one app
  stop_one mail
  if [ -f "$WORK/pg/postmaster.pid" ]; then "$PG_BIN/pg_ctl" -D "$WORK/pg" -m fast -w stop >/dev/null || true; fi
}
ready() { curl -fsS -o /dev/null "$BASE/api/health" 2>/dev/null; }
psql_review() { "$PG_BIN/psql" -q -h 127.0.0.1 -p "$PG_PORT" -U review -d "$DB" -c "$1"; }
# Repeated sign-ins from here would run into the login limit.
allow_sign_in() { psql_review "delete from rate_limits where key like 'login%'"; }
# Members a test removed or left are back.
restore_members() { psql_review "update chat_memberships m set status='active' from users u where u.id=m.user_id and m.status in ('left','removed') and u.email like '%@review.example.edu'"; }
# What testLeaveAndRejoin wrote on earlier runs, which would push the seeded messages off the screen.
clear_test_messages() { psql_review "delete from chat_messages m using users u where u.id=m.author_id and u.email like '%@review.example.edu' and (m.body='Back again' or m.body ~ '^News [0-9A-F]{8}\$')"; }
# The account that hasn't seen the first-run tour, again.
reset_tour() { psql_review "update user_settings s set tour_web_seen_at=null, tour_ios_seen_at=null from users u where u.id=s.user_id and u.email='new@review.example.edu'"; }
# Simulators of our own. Each one's id is written down when it is created here, and only those are ever
# used, installed on or deleted: a device that merely has the same name is somebody else's.
our_simulator() {
  local id
  [ -f "$WORK/simulator-$1" ] || return 1
  id="$(cat "$WORK/simulator-$1")"
  [[ "$id" =~ ^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$ ]] || return 1
  xcrun simctl list devices | grep -F "DR Review $1 ($id)" >/dev/null || return 1
  echo "$id"
}
simulator() {
  local type id
  case "$1" in iphone) type="iPhone 17 Pro" ;; ipad) type="iPad Pro 11-inch (M5)" ;; *) echo "Use iphone or ipad." >&2; return 1 ;; esac
  if ! id="$(our_simulator "$1")"; then
    id="$(xcrun simctl create "DR Review $1" "$type")" || return 1
    echo "$id" >"$WORK/simulator-$1"
  fi
  echo "$id"
}
# Installed fresh, so the last account doesn't carry over.
install_app() {
  [ -n "${SKIP_BUILD:-}" ] || xcodebuild -quiet -project ios/DueReminder.xcodeproj -scheme DueReminder -configuration Debug -destination "platform=iOS Simulator,id=$1" -derivedDataPath .data/ios-build build
  xcrun simctl bootstatus "$1" -b >/dev/null
  xcrun simctl uninstall "$1" app.duereminder.ios 2>/dev/null || true
  xcrun simctl install "$1" .data/ios-build/Build/Products/Debug-iphonesimulator/DueReminder.app
}
need_app() { ready || { echo "Run scripts/local-review.sh start first." >&2; exit 1; }; }

case "${1:-}" in
  start)
    stop
    if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $PORT is in use. Set REVIEW_PORT." >&2; exit 1; fi
    [ -n "${SKIP_BUILD:-}" ] || npm run build
    [ -d "$WORK/pg" ] || "$PG_BIN/initdb" -D "$WORK/pg" -U review --auth=trust --locale=C --encoding=UTF8 >/dev/null
    "$PG_BIN/pg_ctl" -D "$WORK/pg" -l "$WORK/pg.log" -w -o "-p $PG_PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start >/dev/null
    "$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U review -d postgres -tAc "select 1 from pg_database where datname='$DB'" | grep -q 1 || "$PG_BIN/createdb" -h 127.0.0.1 -p "$PG_PORT" -U review "$DB"
    npx tsx scripts/migrate.ts
    npx tsx scripts/seed-review.ts
    nohup npx tsx scripts/dev-smtp-sink.ts >"$WORK/mail.log" 2>&1 &
    echo $! >"$WORK/mail.pid"
    nohup npx next start -H 127.0.0.1 --port "$PORT" >"$WORK/app.log" 2>&1 &
    echo $! >"$WORK/app.pid"
    for _ in $(seq 60); do ready && break; sleep 0.5; done
    ready || { tail -20 "$WORK/app.log" >&2; exit 1; }
    echo "Ready: $BASE"
    ;;
  e2e)
    need_app
    shift
    # A run opens about 70 sample workspaces, so a few in an hour would reach the limits.
    psql_review "delete from rate_limits where key like 'demo:%' or key like 'signup%' or key like 'login%'"
    if [ -z "${PLAYWRIGHT_CHROMIUM_PATH:-}" ]; then
      PLAYWRIGHT_CHROMIUM_PATH="$(find "$HOME/Library/Caches/ms-playwright" -type f -perm +111 \( -name 'Google Chrome for Testing' -o -name Chromium \) 2>/dev/null | sort | tail -1)"
      export PLAYWRIGHT_CHROMIUM_PATH
    fi
    E2E_BASE_URL="$BASE" E2E_CHAT_DB_URL="$DATABASE_URL" npx playwright test "$@"
    ;;
  ios)
    need_app
    DEVICE="$(simulator "${2:-iphone}")"
    allow_sign_in
    install_app "$DEVICE"
    # Xcode 27 shows simulators in Device Hub, earlier versions in Simulator.
    XCODE="$(xcode-select -p)"
    open "$XCODE/../Applications/DeviceHub.app" 2>/dev/null || open "$XCODE/Applications/Simulator.app" 2>/dev/null || true
    export SIMCTL_CHILD_DR_SERVER="$BASE" SIMCTL_CHILD_DR_TAB="${DR_TAB:-today}"
    [ -z "${DR_PAGE:-}" ] || export SIMCTL_CHILD_DR_PAGE="$DR_PAGE"
    if [ -n "${DR_DEMO:-}" ]; then
      export SIMCTL_CHILD_DR_DEMO=1
    else
      MAIL="${WHO:-student}@review.example.edu"
      [ "${WHO:-}" != outsider ] || MAIL=outsider@elsewhere.example.org
      export SIMCTL_CHILD_DR_EMAIL="$MAIL" SIMCTL_CHILD_DR_PASSWORD=local-review-only
    fi
    if [ -n "${DR_SELFTEST:-}" ]; then
      # The app stays open after its checks, so stop at the line that ends them.
      SIMCTL_CHILD_DR_SELFTEST=1 xcrun simctl launch --console-pty "$DEVICE" app.duereminder.ios | awk '/\[selftest\]/ { print; fflush() } /\[selftest\] DONE/ { system("xcrun simctl terminate \"'"$DEVICE"'\" app.duereminder.ios"); exit }'
    else
      xcrun simctl launch "$DEVICE" app.duereminder.ios
    fi
    ;;
  ios-test)
    need_app
    DEVICE="$(simulator "${2:-iphone}")"
    allow_sign_in
    restore_members
    clear_test_messages
    reset_tour
    # Also afterwards, so the made-up chat is as it was for checking by hand.
    trap "restore_members; reset_tour" EXIT
    install_app "$DEVICE"
    RESULT="$WORK/ios-test-${2:-iphone}-$(date +%H%M%S).xcresult"
    xcodebuild -quiet -project ios/Checks/ReviewUI/ReviewUI.xcodeproj -scheme ReviewUI -destination "platform=iOS Simulator,id=$DEVICE" -derivedDataPath "$WORK/ios-test-build-${2:-iphone}" -resultBundlePath "$RESULT" ${ONLY:+$(printf -- '-only-testing:ReviewUI/ReviewUITests/%s ' $ONLY)} test && echo "Passed on ${2:-iphone}. Screenshots: $RESULT"
    ;;
  stop)
    stop
    echo "Stopped."
    ;;
  clean)
    stop
    for kind in iphone ipad; do
      if id="$(our_simulator "$kind")"; then xcrun simctl delete "$id"; fi
    done
    rm -rf "${WORK:?}"
    echo "Deleted the review data."
    ;;
  *)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
