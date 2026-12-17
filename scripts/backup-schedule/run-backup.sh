#!/bin/bash
# The weekly backup, as launchd runs it (com.finhub.backup). Checks what `npm run backup` needs,
# runs it, and shows a macOS notification if anything fails. Prints no secret; never sets
# FINHUB_BACKUP_DB_URL (the target stays the linked production project).
#
# Overridable for a throwaway run: FINHUB_BACKUP_DIR, FINHUB_BACKUP_ORBSTACK_WAIT (seconds, default 90),
# FINHUB_BACKUP_MIN_AGE_DAYS (default 6; 0 forces a run), FINHUB_BACKUP_RETRY_WAIT (seconds before the one retry,
# default 120).
# Extra PATH entries are appended AFTER the inherited PATH, so a stub earlier in PATH wins.
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOG_HINT="~/Library/Logs/finhub-backup.log"
export PATH="$PATH:/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.orbstack/bin:/usr/bin:/bin"
export FINHUB_BACKUP_DIR="${FINHUB_BACKUP_DIR:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/FinHub/backups}"
WAIT="${FINHUB_BACKUP_ORBSTACK_WAIT:-90}"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

fail() {
  log "BŁĄD: $*"
  osascript -e "display notification \"Kopia zapasowa FinHub nie powiodła się — szczegóły w $LOG_HINT\" with title \"FinHub\"" >/dev/null 2>&1 || true
  exit 1
}

log "Start kopii zapasowej."

command -v node >/dev/null 2>&1 || fail "Nie znaleziono node w PATH."
command -v npm >/dev/null 2>&1 || fail "Nie znaleziono npm w PATH."
command -v age >/dev/null 2>&1 || fail "Nie znaleziono age w PATH (brew install age)."

# The destination lives in iCloud Drive; if iCloud Drive is off, its parent is missing.
dest_parent="$(dirname "$FINHUB_BACKUP_DIR")"
if [ ! -d "$FINHUB_BACKUP_DIR" ]; then
  [ -d "$dest_parent" ] || fail "Katalog nadrzędny miejsca docelowego nie istnieje: $dest_parent (iCloud Drive wyłączony? uruchom npm run backup:schedule:install)."
  mkdir -p "$FINHUB_BACKUP_DIR" || fail "Nie można utworzyć katalogu docelowego: $FINHUB_BACKUP_DIR"
fi

cd "$REPO" || fail "Brak katalogu repozytorium: $REPO"

# Weekly, whenever the Mac is awake: launchd starts this every hour on the hour and at every login (RunAtLoad;
# until 2026-12-12 only at 21:00, which a lid-closed MacBook kept missing); a backup newer than FINHUB_BACKUP_MIN_AGE_DAYS (default 6) means there is nothing to do.
MIN_AGE="${FINHUB_BACKUP_MIN_AGE_DAYS:-6}"
# A run killed mid-way (the Mac shut down) leaves its temporary file, `.tmp-<hex>.sql.gz.age`
# (scripts/production-backup, TEMP_FILE_PREFIX). It is not a backup: it must never count as a recent
# one, and one older than a day can only be such an orphan, so it is removed (#58, review O3).
find "$FINHUB_BACKUP_DIR" -maxdepth 1 -type f -name '.tmp-*.sql.gz.age' -mtime +0 -delete 2>/dev/null || true
recent="$(find "$FINHUB_BACKUP_DIR" -maxdepth 1 -type f -name '*.sql.gz.age' ! -name '.tmp-*' -mtime "-$MIN_AGE" 2>/dev/null | head -n 1)"
if [ -n "$recent" ]; then
  log "Ostatnia kopia jest młodsza niż ${MIN_AGE} dni — nic do zrobienia."
  exit 0
fi
# A MacBook with its lid closed on battery cannot stay awake: launchd fires the missed run in a few-second DarkWake,
# the Mac sleeps again mid-dump and pg_dump dies on "SSL connection has been closed unexpectedly" (2026-12-06..12,
# measured from `pmset -g log`). Such a run is skipped, not failed: the hourly schedule tries again once the lid is
# open. With the lid open, or on AC power, `caffeinate` below keeps the Mac awake for the whole dump.
lid_closed() { ioreg -r -k AppleClamshellState -d 4 2>/dev/null | grep -q '"AppleClamshellState" = Yes'; }
on_battery() { pmset -g batt 2>/dev/null | head -n 1 | grep -q "Battery Power"; }
if lid_closed && on_battery; then
  log "Pokrywa zamknięta i zasilanie z baterii — Mac uśnie w trakcie zrzutu. Pomijam; spróbuję przy następnym uruchomieniu."
  exit 0
fi

# `supabase db dump` runs pg_dump in a container, so the container runtime must answer. Checked only once a backup
# is due (2026-11-13, Docker on demand): the nightly no-op no longer starts OrbStack. Its image stays through
# prunes via `finhub-backup-pin` (scripts/docker-idle/stop.sh); OrbStack is left up and the next `db:stop` quits it.
if ! docker info >/dev/null 2>&1; then
  log "Docker/OrbStack nie odpowiada — uruchamiam OrbStack (czekam do ${WAIT}s)."
  open -a OrbStack >/dev/null 2>&1 || fail "Nie udało się uruchomić OrbStack."
  waited=0
  until docker info >/dev/null 2>&1; do
    if [ "$waited" -ge "$WAIT" ]; then
      fail "OrbStack nie odpowiedział w ${WAIT}s."
    fi
    sleep 3
    waited=$((waited + 3))
  done
  log "OrbStack odpowiada."
fi

# -i: no idle sleep while the dump runs; -s: no system sleep at all, honoured on AC power only (lid closed included).
run_backup() {
  if command -v caffeinate >/dev/null 2>&1; then
    caffeinate -i -s npm run backup
  else
    npm run backup
  fi
}

# One retry: a COPY of raw_payloads cut by the network with the Mac awake (2026-12-06 21:02, display on) is transient.
# The dump script cleans up its own temporary file on failure, so a retry starts from nothing.
RETRY_WAIT="${FINHUB_BACKUP_RETRY_WAIT:-120}"
if run_backup; then
  log "Kopia zapasowa zakończona powodzeniem."
  exit 0
fi
code=$?
log "npm run backup zakończyło się kodem $code — ponawiam raz za ${RETRY_WAIT}s."
sleep "$RETRY_WAIT"
if lid_closed && on_battery; then
  log "Pokrywa zamknięta i zasilanie z baterii — nie ponawiam; spróbuję przy następnym uruchomieniu."
  exit 0
fi
if run_backup; then
  log "Kopia zapasowa zakończona powodzeniem (druga próba)."
else
  code=$?
  fail "npm run backup zakończyło się kodem $code (także w drugiej próbie)."
fi
