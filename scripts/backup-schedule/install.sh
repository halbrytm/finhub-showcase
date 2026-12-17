#!/bin/bash
# Installs (or re-installs) the weekly backup LaunchAgent com.finhub.backup. Idempotent.
#   install.sh                 render into ~/Library/LaunchAgents, create the iCloud dir, bootstrap
#   install.sh --render <file> only render the plist to <file>; touches nothing else
#   install.sh --uninstall     bootout and remove the plist (the backups and the log stay)
set -eu

LABEL="com.finhub.backup"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEMPLATE="$REPO/scripts/backup-schedule/com.finhub.backup.plist.template"
BACKUP_DIR="${FINHUB_BACKUP_DIR:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/FinHub/backups}"
AGENT_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

render() {
  local out="$1" text
  text="$(cat "$TEMPLATE")"
  text="${text//@REPO@/$REPO}"
  text="${text//@HOME@/$HOME}"
  text="${text//@BACKUP_DIR@/$BACKUP_DIR}"
  printf '%s\n' "$text" > "$out"
}

case "${1:-}" in
  --render)
    [ -n "${2:-}" ] || { echo "Użycie: install.sh --render <plik>" >&2; exit 2; }
    render "$2"
    ;;
  --uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$AGENT_PLIST"
    echo "Usunięto harmonogram $LABEL. Kopie i log zostają na miejscu."
    ;;
  "")
    mkdir -p "$BACKUP_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    render "$AGENT_PLIST"
    plutil -lint "$AGENT_PLIST" >/dev/null
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$AGENT_PLIST"
    echo "Zainstalowano $LABEL: co godzinę i przy logowaniu, kopia gdy ostatnia ma 6+ dni, katalog docelowy: $BACKUP_DIR"
    echo "Uruchom raz teraz: launchctl kickstart -k $DOMAIN/$LABEL"
    ;;
  *)
    echo "Nieznany argument: $1" >&2
    exit 2
    ;;
esac
