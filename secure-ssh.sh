#!/usr/bin/env bash
set -euo pipefail

# ============================================================
#  Turns off SSH password login and allows SSH keys only.
#
#  Refuses to start unless the login user has a usable key, and
#  undoes the change unless you confirm that a new login works.
# ============================================================

DROPIN_DIR=/etc/ssh/sshd_config.d
# sshd keeps the first value it reads, so this must sort before files like 50-cloud-init.conf.
DROPIN="$DROPIN_DIR/00-easy-xray-ssh-keys-only.conf"
CONFIRM_SECONDS="${CONFIRM_SECONDS:-180}"

info() { echo "INFO  $*"; }
warn() { echo "WARN  $*" >&2; }
die()  { echo "ERROR $*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: sudo bash secure-ssh.sh [OPTIONS]

Turns off SSH password login for every account and allows SSH keys only.

Options:
  --user NAME       Account you log in with. It must have a key before passwords
                    are turned off (default: the user who ran sudo, else root)
  --key "KEY"       Public key to add for that account, e.g. "ssh-ed25519 AAAA... me@laptop"
  --key-file FILE   Or: a file on this server with one or more public keys to add
  --yes             Don't ask to confirm that a new login works. Only use this if
                    you already log in with a key: a mistake can lock you out
  --revert          Remove this script's setting. Added keys are kept
  -h, --help        Show this help

Create a key on your own computer, not on the server:
  ssh-keygen -t ed25519
  cat ~/.ssh/id_ed25519.pub
EOF
}

LOGIN_USER="${SUDO_USER:-root}"
NEW_KEYS=""
ASSUME_YES=false
REVERT=false

need_value() { [[ $# -ge 2 && -n "$2" ]] || die "$1 needs a value."; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --user)     need_value "$@"; LOGIN_USER="$2"; shift 2 ;;
    --key)      need_value "$@"; NEW_KEYS+="$2"$'\n'; shift 2 ;;
    --key-file) need_value "$@"; [[ -r "$2" ]] || die "Cannot read $2."; NEW_KEYS+="$(<"$2")"$'\n'; shift 2 ;;
    --yes)      ASSUME_YES=true; shift ;;
    --revert)   REVERT=true; shift ;;
    -h|--help)  usage; exit 0 ;;
    *)          die "Unknown option: $1. See --help." ;;
  esac
done

[[ $EUID -eq 0 ]] || die "Run this as root, e.g. with sudo."
SSHD="$(command -v sshd || echo /usr/sbin/sshd)"
[[ -x "$SSHD" ]] || die "The OpenSSH server (sshd) is not installed."
# sshd won't check its config without this; it can be missing while systemd socket activation is waiting.
mkdir -p /run/sshd
chmod 0755 /run/sshd

# ------------------------------------------------------------
# Helpers
# ------------------------------------------------------------

# The value sshd really uses for an account, after every included file and Match block.
CLIENT_ADDR="${SSH_CONNECTION:-192.0.2.1}"
CLIENT_ADDR="${CLIENT_ADDR%% *}"
effective() { # user setting
  "$SSHD" -T -C "user=$1,host=client,addr=$CLIENT_ADDR,laddr=127.0.0.1,lport=22" |
    awk -v key="$2" '$1 == key { sub(/^[^ ]+ /, ""); print }'
}

password_login_on() { # user
  [[ "$(effective "$1" passwordauthentication)" != no || "$(effective "$1" kbdinteractiveauthentication)" != no ]]
}

# Reloading keeps open sessions. Fails if nothing could be told to re-read its config.
reload_sshd() {
  "$SSHD" -t || return 1
  if command -v systemctl >/dev/null; then
    local unit
    for unit in ssh.service sshd.service; do
      if systemctl is-active --quiet "$unit"; then
        systemctl reload "$unit"
        # A bare return would give the status from before the trap when rollback calls this.
        return $?
      fi
    done
    # Socket activation with no server running yet: the next connection starts one with the new config.
    systemctl is-active --quiet ssh.socket || systemctl is-active --quiet sshd.socket
  else
    service ssh reload || service sshd reload
  fi
}

# Files in the home directory are touched as their owner, never as root.
as_login_user() {
  if [[ "$LOGIN_USER" == root ]]; then "$@"; else runuser -u "$LOGIN_USER" -- "$@"; fi
}

# Public keys that give a normal login. Cloud images put a command= key on root that only prints a message.
usable_keys() {
  local file
  for file in "${KEY_FILES[@]}"; do
    as_login_user cat "$file" 2>/dev/null | grep -v -E '^[[:space:]]*(#|$)|command=' || true
  done
}

# ------------------------------------------------------------
# Revert
# ------------------------------------------------------------
if [[ "$REVERT" == true ]]; then
  [[ -f "$DROPIN" ]] || die "Nothing to revert: $DROPIN does not exist."
  rm -f "$DROPIN"
  reload_sshd || die "Removed $DROPIN, but could not reload the SSH server. Restart it yourself."
  if password_login_on "$LOGIN_USER"; then
    info "Reverted. Password login is on again for $LOGIN_USER."
  else
    warn "Reverted, but other SSH settings on this server still turn password login off for $LOGIN_USER."
  fi
  exit 0
fi

# ------------------------------------------------------------
# Check that the account can log in with a key
# ------------------------------------------------------------
ACCOUNT="$(getent passwd "$LOGIN_USER")" || die "There is no user named $LOGIN_USER."
IFS=: read -r _ _ _ _ _ LOGIN_HOME LOGIN_SHELL <<<"$ACCOUNT"
[[ ! "$LOGIN_SHELL" =~ (nologin|false)$ ]] || die "$LOGIN_USER is not allowed to log in. Choose another account with --user."

"$SSHD" -t || die "The current SSH configuration is already broken. Fix it first."

if [[ "$LOGIN_USER" == root ]]; then
  case "$(effective root permitrootlogin)" in
    no|forced-commands-only) die "This server doesn't allow root to log in over SSH. Choose another account with --user." ;;
  esac
fi

# Two-step setups such as "publickey,password" would stop working entirely.
METHODS="$(effective "$LOGIN_USER" authenticationmethods)"
[[ " $METHODS " == *" any "* || " $METHODS " == *" publickey "* ]] ||
  die "AuthenticationMethods is set to '$METHODS', so a key alone is not enough to log in. Change that first."

KEY_FILES=()
read -r -a patterns <<<"$(effective "$LOGIN_USER" authorizedkeysfile)"
for file in "${patterns[@]}"; do
  [[ "$file" != none ]] || continue
  file="${file//%h/$LOGIN_HOME}"
  file="${file//%u/$LOGIN_USER}"
  [[ "$file" == /* ]] || file="$LOGIN_HOME/$file"
  KEY_FILES+=("$file")
done
[[ ${#KEY_FILES[@]} -gt 0 ]] || die "This server doesn't read keys from a file (AuthorizedKeysFile is none)."

[[ "$NEW_KEYS" != *"PRIVATE KEY"* ]] || die "That is a private key. Keep it secret and pass the .pub file instead."
while IFS= read -r key; do
  key="${key%$'\r'}"
  [[ -n "$key" && "$key" != \#* ]] || continue
  if [[ ! "$key" =~ ^(ssh-|ecdsa-|sk-)[^[:space:]]+[[:space:]]+([A-Za-z0-9+/=]+) ]] || ! ssh-keygen -l -f - <<<"$key" >/dev/null 2>&1; then
    die "Not a valid public key: ${key:0:60}"
  fi
  if usable_keys | grep -F -- "${BASH_REMATCH[2]}" >/dev/null; then
    info "Key already present: $(ssh-keygen -l -f - <<<"$key")"
    continue
  fi
  # shellcheck disable=SC2016  # Expanded by the inner shell.
  as_login_user sh -c '
    umask 077
    mkdir -p "$(dirname "$1")"
    # Keep a last line without a newline from swallowing the new key.
    if [ -s "$1" ] && [ -n "$(tail -c 1 "$1")" ]; then echo >>"$1"; fi
    printf "%s\n" "$2" >>"$1"
  ' sh "${KEY_FILES[0]}" "$key" || die "Could not write ${KEY_FILES[0]}."
  info "Added key for $LOGIN_USER: $(ssh-keygen -l -f - <<<"$key")"
done <<<"$NEW_KEYS"

KEY_LIST="$(usable_keys | ssh-keygen -l -f - 2>/dev/null)" ||
  die "$LOGIN_USER has no SSH key, so turning passwords off would lock you out. Add one with --key or --key-file; see --help."

# sshd ignores keys that other accounts could have changed.
for file in "${KEY_FILES[@]}"; do
  [[ "$file" == "$LOGIN_HOME"/* ]] || continue
  for path in "$file" "$(dirname "$file")"; do
    if [[ -e "$path" && "$path" != "$LOGIN_HOME" ]]; then as_login_user chmod go-w "$path"; fi
  done
done
[[ -z "$(find -L "$LOGIN_HOME" -maxdepth 0 -perm /022)" ]] ||
  die "Other accounts can write to $LOGIN_HOME, so sshd may ignore its keys. Run: chmod go-w $LOGIN_HOME"

info "Keys that can log in as $LOGIN_USER:"
while IFS= read -r line; do echo "        $line"; done <<<"$KEY_LIST"

if [[ "$ASSUME_YES" != true ]] && ! { : </dev/tty; } 2>/dev/null; then
  die "There is no terminal to confirm on. Run this in an interactive SSH session, or pass --yes."
fi

# ------------------------------------------------------------
# Apply, undoing everything unless it is confirmed
# ------------------------------------------------------------
PREVIOUS=""
[[ ! -f "$DROPIN" ]] || PREVIOUS="$(<"$DROPIN")"

# Also runs when the connection drops, so nothing here may stop at a failed write to the terminal.
rollback() {
  set +e
  trap '' HUP INT TERM PIPE
  if [[ -n "$PREVIOUS" ]]; then printf '%s\n' "$PREVIOUS" >"$DROPIN"; else rm -f "$DROPIN"; fi
  if reload_sshd; then
    warn "The change was not kept. SSH settings are back to what they were."
  else
    warn "Restored the SSH settings, but could not reload the SSH server. Restart it yourself."
  fi
}
trap rollback EXIT
# Only note the signal. Exiting here could cut rollback short when the signal arrives just as it starts.
INTERRUPTED=false
trap 'INTERRUPTED=true' HUP INT TERM

mkdir -p "$DROPIN_DIR"
# ChallengeResponseAuthentication is the name OpenSSH before 8.7 uses for KbdInteractiveAuthentication.
cat >"$DROPIN" <<'EOF'
# Written by easy-xray's secure-ssh.sh. Undo with: secure-ssh.sh --revert
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
EOF
chmod 644 "$DROPIN"

"$SSHD" -t || die "sshd rejected the new settings."
if password_login_on "$LOGIN_USER" || [[ "$(effective "$LOGIN_USER" pubkeyauthentication)" != yes ]]; then
  die "Another SSH setting overrides the new ones. Check /etc/ssh/sshd_config for a Match block, and that it has 'Include $DROPIN_DIR/*.conf' at the top."
fi
reload_sshd || die "Could not reload the SSH server."

if [[ "$ASSUME_YES" != true ]]; then
  cat <<EOF

Password login is now off. Keep this session open and test the key from a NEW terminal on your computer:

  ssh -o PreferredAuthentications=publickey $LOGIN_USER@YOUR_SERVER

EOF
  answer=""
  printf 'Did the new login work? Type yes within %s seconds to keep the change: ' "$CONFIRM_SECONDS"
  # One second at a time: some Bash versions only act on a dropped connection once read returns.
  deadline=$((SECONDS + CONFIRM_SECONDS))
  while [[ "$INTERRUPTED" == false ]] && ((SECONDS < deadline)); do
    status=0
    read -r -t 1 answer </dev/tty || status=$?
    ((status > 128)) || break # Above 128 means no answer yet.
  done
  [[ "$answer" == [Yy][Ee][Ss] ]] || exit 1
fi
trap - EXIT HUP INT TERM

# A Match block can still turn passwords on for some accounts.
while IFS=: read -r name _ uid _ _ _ shell; do
  [[ "$uid" -eq 0 || "$uid" -ge 1000 ]] && [[ ! "$shell" =~ (nologin|false)$ ]] || continue
  if password_login_on "$name"; then warn "Password login is still on for $name because of a Match block in the SSH configuration."; fi
done <<<"$(getent passwd)"

info "Done. SSH accepts keys only. To undo this: secure-ssh.sh --revert"
