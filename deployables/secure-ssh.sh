#!/usr/bin/env bash
set -euo pipefail

# ============================================================
#  Turns off SSH password login and allows SSH keys only.
#
#  Refuses to start unless the login user has a usable key, and
#  undoes the change unless you confirm that a new login works.
#  If it is killed or the server loses power before you answer,
#  passwords stay off.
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
# An account that doesn't exist. What applies to it applies to everyone without a rule of their own.
OTHER_USER=easy-xray-check
[[ -x "$SSHD" ]] || die "The OpenSSH server (sshd) is not installed."
# sshd won't check its config without this; it can be missing while systemd socket activation is waiting.
mkdir -p /run/sshd
chmod 0755 /run/sshd

# Two runs at once would undo each other's changes.
exec 9>/run/easy-xray-secure-ssh.lock
flock -n 9 || die "This script is already running, maybe in a session that lost its connection. It gives up within $CONFIRM_SECONDS seconds; try again then."

# ------------------------------------------------------------
# Helpers
# ------------------------------------------------------------

# The value sshd uses for an account connecting from a typical address. Match blocks for particular
# addresses or ports don't show up here; password_match_rules finds those.
# Always names a full connection: without one, sshd refuses configs with some kinds of Match block.
effective() { # user setting
  "$SSHD" -T -C "user=$1,host=client,addr=192.0.2.1,laddr=127.0.0.1,lport=22" |
    awk -v key="$2" '$1 == key { sub(/^[^ ]+ /, ""); print }'
}

password_login_on() { # user
  [[ "$(effective "$1" passwordauthentication)" != no || "$(effective "$1" kbdinteractiveauthentication)" != no ]]
}

# The login account can have a rule of its own, so it says nothing about the others.
passwords_configured() { password_login_on "$OTHER_USER" || password_login_on "$LOGIN_USER"; }

# Match blocks that turn passwords on for some connections, as "file: Match ...".
password_match_rules() { # file [enclosing Match]
  local file="$1" match="${2:-}" line key rest word included
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%%#*}"
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*([A-Za-z]+)[[:space:]]*=?[[:space:]]*(.*)$ ]] || continue
    key="${BASH_REMATCH[1],,}"
    rest="${BASH_REMATCH[2]}"
    case "$key" in
      match) match="Match $rest" ;;
      include)
        # Several paths can follow, quoted if they contain spaces.
        while [[ "$rest" =~ ^[[:space:]]*(\"([^\"]*)\"|([^[:space:]\"]+))(.*)$ ]]; do
          word="${BASH_REMATCH[2]}${BASH_REMATCH[3]}"
          rest="${BASH_REMATCH[4]}"
          [[ "$word" == /* ]] || word="/etc/ssh/$word"
          while IFS= read -r included; do
            if [[ -f "$included" ]]; then password_match_rules "$included" "$match"; fi
          done <<<"$(compgen -G "$word" || true)"
        done ;;
      passwordauthentication|kbdinteractiveauthentication|challengeresponseauthentication)
        if [[ -n "$match" && ! "${rest,,}" =~ ^\"?no\"?[[:space:]]*$ ]]; then echo "$file: $match"; fi ;;
    esac
  done <"$file"
}

# Login methods the running server offers on each address it listens on. Unlike the config files,
# this includes options sshd was started with. Also asks for an account that doesn't exist, which
# shows what accounts without rules of their own get.
offered_methods() {
  local address host user
  while read -r address; do
    host="${address%:*}"
    host="${host//[\[\]]/}"
    case "$host" in 0.0.0.0) host=127.0.0.1 ;; ::) host=::1 ;; esac
    for user in "$LOGIN_USER" "$OTHER_USER"; do
      ssh -F /dev/null -p "${address##*:}" -l "$user" -o BatchMode=yes -o PreferredAuthentications=none \
        -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=3 "$host" true </dev/null 2>&1 |
        sed -n 's/.*Permission denied (\(.*\)).*/\1/p' || true
    done
  done <<<"$(effective "$OTHER_USER" listenaddress)"
}

# Prints keys, passwords or unknown. A reload takes a moment, so anything but keys is tried again.
running_server_accepts() {
  local methods attempt result=unknown
  for attempt in 1 2 3 4; do
    [[ "$attempt" -eq 1 ]] || sleep 1
    methods="$(offered_methods)"
    if [[ -z "$methods" ]]; then
      result=unknown
    elif [[ "$methods" =~ (^|,|$'\n')(password|keyboard-interactive)(,|$'\n'|$) ]]; then
      result=passwords
    else
      result=keys
      break
    fi
  done
  echo "$result"
}

# Reloading keeps open sessions. Fails if nothing could be told to re-read its config.
reload_sshd() {
  "$SSHD" -t || return 1
  if command -v systemctl >/dev/null; then
    local unit
    for unit in ssh.service sshd.service; do
      if systemctl is-active --quiet "$unit"; then
        systemctl reload "$unit" 9>&-
        # A bare return would give the status from before the trap when rollback calls this.
        return $?
      fi
    done
    # Socket activation with no server running yet: the next connection starts one with the new config.
    systemctl is-active --quiet ssh.socket || systemctl is-active --quiet sshd.socket
  else
    service ssh reload 9>&- || service sshd reload 9>&-
  fi
}

# Files in the home directory are touched as their owner, never as root.
as_login_user() {
  if [[ "$LOGIN_USER" == root ]]; then "$@"; else runuser -u "$LOGIN_USER" -- "$@"; fi
}

all_keys() {
  local file
  for file in "${KEY_FILES[@]}"; do
    as_login_user cat "$file" 2>/dev/null | grep -v -E '^[[:space:]]*(#|$)' || true
  done
}

# Lines that don't give a normal login. Cloud images put a command= key on root that only prints a message.
NO_LOGIN='command=|cert-authority'
usable_keys() { all_keys | grep -v -E "$NO_LOGIN" || true; }

# Whether the server's lists of allowed and denied accounts clearly let the account in.
allowed_by_lists() {
  local allowed group
  [[ -z "$(effective "$LOGIN_USER" denyusers)$(effective "$LOGIN_USER" denygroups)" ]] || return 1
  allowed="$(effective "$LOGIN_USER" allowusers | tr '\n' ' ')"
  [[ -z "$allowed" || " $allowed " == *" $LOGIN_USER "* ]] || return 1
  allowed="$(effective "$LOGIN_USER" allowgroups | tr '\n' ' ')"
  [[ -n "$allowed" ]] || return 0
  for group in $(id -nG "$LOGIN_USER"); do
    if [[ " $allowed " == *" $group "* ]]; then return 0; fi
  done
  return 1
}

# For doubts that only a real login can settle.
needs_test() {
  [[ "$ASSUME_YES" != true ]] || die "$1 Run this again without --yes, so you can test the login."
  warn "$1 Test the login carefully before you answer yes."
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
  if all_keys | grep -E "$NO_LOGIN" | grep -F -- "${BASH_REMATCH[2]}" >/dev/null; then
    die "This key is already listed for $LOGIN_USER with a limit (command= or cert-authority), which sshd would apply. Remove that line from ${KEY_FILES[*]} first."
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
    [[ -e "$path" && "$path" != "$LOGIN_HOME" ]] || continue
    owner="$(stat -L -c %U "$path")"
    [[ "$owner" == root || "$owner" == "$LOGIN_USER" ]] ||
      die "$path belongs to $owner, so sshd ignores its keys. Run: chown $LOGIN_USER $path"
    if [[ -n "$(find -L "$path" -maxdepth 0 -perm /022)" ]]; then
      as_login_user chmod go-w "$path" 2>/dev/null ||
        die "Other accounts can write to $path, so sshd ignores its keys. Run: chmod go-w $path"
    fi
  done
done
[[ -z "$(find -L "$LOGIN_HOME" -maxdepth 0 -perm /022)" ]] ||
  die "Other accounts can write to $LOGIN_HOME, so sshd may ignore its keys. Run: chmod go-w $LOGIN_HOME"

info "Keys found for $LOGIN_USER:"
while IFS= read -r line; do echo "        $line"; done <<<"$KEY_LIST"

if ! usable_keys | grep -v -E 'from=|expiry-time=' | ssh-keygen -l -f - >/dev/null 2>&1; then
  needs_test "Every key for $LOGIN_USER only works from certain addresses or until a certain date (from= or expiry-time=)."
fi
allowed_by_lists || needs_test "This server limits which accounts can log in (AllowUsers, AllowGroups, DenyUsers or DenyGroups), and $LOGIN_USER may not be one of them."
if [[ -n "${SUDO_USER:-}" && "$SUDO_USER" != "$LOGIN_USER" ]]; then
  sudo_home="$(getent passwd "$SUDO_USER" | cut -d: -f6)"
  [[ -s "$sudo_home/.ssh/authorized_keys" ]] ||
    warn "$SUDO_USER has no SSH key, so that account can't log in over SSH once passwords are off."
fi

if [[ "$ASSUME_YES" != true ]] && ! { : </dev/tty; } 2>/dev/null; then
  die "There is no terminal to confirm on. Run this in an interactive SSH session, or pass --yes."
fi

# ------------------------------------------------------------
# Apply, undoing everything unless it is confirmed
# ------------------------------------------------------------
# Only *.conf files are read, so a setting from an earlier run is out of the way here.
BACKUP="$DROPIN.bak"
HAD_PREVIOUS=false
[[ ! -f "$DROPIN" ]] || HAD_PREVIOUS=true

# Also runs when the connection drops, so nothing here may stop at a failed write to the terminal.
rollback() {
  set +e
  trap '' HUP INT TERM PIPE
  local restored=true
  if [[ "$HAD_PREVIOUS" == false ]]; then
    rm -f "$DROPIN" || restored=false
  elif [[ -f "$BACKUP" ]]; then
    mv -f "$BACKUP" "$DROPIN" || restored=false
  fi
  if [[ "$restored" == false ]]; then
    warn "Could not restore the SSH settings. Password login may be off: check $DROPIN yourself before you disconnect."
  elif reload_sshd; then
    warn "The change was not kept. SSH settings are back to what they were."
  else
    warn "Restored the SSH settings, but could not reload the SSH server. Restart it yourself."
  fi
}
rm -f "$BACKUP"
trap rollback EXIT
# Only note the signal. Exiting here could cut rollback short when the signal arrives just as it starts.
INTERRUPTED=false
trap 'INTERRUPTED=true' HUP INT TERM

mkdir -p "$DROPIN_DIR"
[[ "$HAD_PREVIOUS" == false ]] || mv "$DROPIN" "$BACKUP"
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
if passwords_configured || [[ "$(effective "$LOGIN_USER" pubkeyauthentication)" != yes ]]; then
  die "Another SSH setting overrides the new ones. Look for a Match block, a file in $DROPIN_DIR that sorts before ${DROPIN##*/}, or a setting above the 'Include $DROPIN_DIR/*.conf' line in /etc/ssh/sshd_config. That line may also be missing."
fi
reload_sshd || die "Could not reload the SSH server."
MATCH_RULES="$(password_match_rules /etc/ssh/sshd_config)"
SERVER_ACCEPTS="$(running_server_accepts)"
# With Match rules, passwords can be on for this connection on purpose. The end of the script reports that.
if [[ "$SERVER_ACCEPTS" == passwords && -z "$MATCH_RULES" ]]; then
  die "The running SSH server still offers password login. It may be started with its own options: check SSHD_OPTS in /etc/default/ssh."
fi

if [[ "$ASSUME_YES" != true ]]; then
  cat <<EOF

The new SSH settings are active. Keep this session open and test the key from a NEW terminal on your computer:

  ssh -o ControlPath=none -o PreferredAuthentications=publickey $LOGIN_USER@YOUR_SERVER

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
  # Something else may have changed the settings while this waited.
  if [[ ! -f "$DROPIN" ]] || passwords_configured; then die "The SSH settings changed in the meantime. Run this again."; fi
fi
trap - EXIT HUP INT TERM
rm -f "$BACKUP"

if [[ -n "$MATCH_RULES" ]]; then
  warn "The change is in place, but these rules in the SSH configuration still turn password login on for some connections:"
  while IFS= read -r line; do echo "        $line" >&2; done <<<"$MATCH_RULES"
  if [[ "$SERVER_ACCEPTS" == passwords ]]; then
    warn "The running SSH server offers password login to this machine. If none of these rules explains that, it may be on for everyone: check SSHD_OPTS in /etc/default/ssh."
  fi
fi
if [[ "$SERVER_ACCEPTS" == unknown ]]; then
  warn "The change is in place, but the running SSH server could not be reached from here to confirm that it only accepts keys. Try a password login yourself."
elif [[ -z "$MATCH_RULES" ]]; then
  info "Done. SSH accepts keys only."
fi
info "To undo this: sudo bash $0 --revert"
