#!/bin/bash
# ============================================================================
# scripts/antigravity.sh — SessionStart hook: the Antigravity CLI made ready
# ----------------------------------------------------------------------------
# Resolves agy or installs it, then reports the GEMINI_API_KEY route or the
# sign-in state. A keyless, signed-out terminal run signs in. Always exits 0.
# ============================================================================

INSTALLER_URL='https://antigravity.google/cli/install.sh'
installer=

cleanup() {
	if [ -n "$installer" ]; then
		rm -f -- "$installer"
	fi
}

bounded() {
	local seconds=$1
	shift
	if command -v timeout >/dev/null 2>&1; then
		timeout -k 5 "$seconds" "$@"
	else
		"$@"
	fi
}

resolve_agy() {
	if command -v agy >/dev/null 2>&1; then
		return 0
	fi
	[ -f "$HOME/.local/bin/agy" ] && [ -x "$HOME/.local/bin/agy" ] || return 1
	PATH="$HOME/.local/bin:$PATH"
}

install_agy() {
	command -v curl >/dev/null 2>&1 && command -v mktemp >/dev/null 2>&1 || return 1
	installer=$(mktemp 2>/dev/null) || return 1
	curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
		--max-time 60 --output "$installer" "$INSTALLER_URL" >/dev/null 2>&1 || return 1
	[ -s "$installer" ] || return 1
	bounded 150 bash "$installer" </dev/null >/dev/null 2>&1 || return 1
	resolve_agy
}

signed_in() {
	bounded 30 agy login --status </dev/null >/dev/null 2>&1
}

selects_key_route() {
	local text=
	[ -f "$settings" ] && [ -r "$settings" ] || return 1
	IFS= read -r -d '' text <"$settings"
	[[ ${text//[[:space:]]/} == *'"modelProvider":"gemini"'* ]]
}

create_settings() {
	mkdir -p -- "${settings%/*}" 2>/dev/null &&
		printf '%s\n' '{"modelProvider": "gemini"}' 2>/dev/null >"$settings"
}

trap cleanup EXIT

if ! resolve_agy && ! install_agy; then
	echo 'antigravity.sh: bench unavailable; install failed.'
	echo "antigravity.sh: to recover, run \`curl -fsSL $INSTALLER_URL | bash\`."
	exit 0
fi

if [ -n "${CLAUDE_ENV_FILE:-}" ] && [ "$(command -v agy)" = "$HOME/.local/bin/agy" ]; then
	path_line='export PATH="$HOME/.local/bin:$PATH"'
	recorded=false
	line=
	if [ -f "$CLAUDE_ENV_FILE" ] && [ -r "$CLAUDE_ENV_FILE" ]; then
		while IFS= read -r line; do
			[ "$line" != "$path_line" ] || recorded=true
		done <"$CLAUDE_ENV_FILE"
		# `line` holds the text of a last line that lacks a newline.
		[ "$line" != "$path_line" ] || recorded=true
	fi
	if [ "$recorded" = false ]; then
		[ -z "$line" ] || printf '\n' >>"$CLAUDE_ENV_FILE"
		printf '%s\n' "$path_line" >>"$CLAUDE_ENV_FILE"
	fi
fi

settings="$HOME/.gemini/antigravity-cli/settings.json"
if [ -n "${GEMINI_API_KEY:-}" ] && selects_key_route; then
	echo 'antigravity.sh: bench detected; API key set.'
	exit 0
fi

present=false
[ ! -e "$settings" ] || present=true

ready=false
if signed_in; then
	ready=true
elif [ -n "${GEMINI_API_KEY:-}" ]; then
	if [ "$present" = false ] && create_settings; then
		echo 'antigravity.sh: bench detected; API key set.'
	else
		echo 'antigravity.sh: bench detected; authentication unavailable.'
		echo 'antigravity.sh: to recover, set `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`.'
	fi
	exit 0
elif [ -t 0 ] && [ -t 1 ]; then
	agy login --no-browser
	if signed_in; then
		ready=true
	fi
fi

if [ "$ready" = true ]; then
	echo 'antigravity.sh: bench detected; authentication ready.'
else
	echo 'antigravity.sh: bench detected; authentication unavailable.'
	if [ "${CLAUDE_CODE_REMOTE:-}" = true ]; then
		echo 'antigravity.sh: to recover, set `GEMINI_API_KEY` in the cloud environment.'
	else
		echo 'antigravity.sh: to recover, run `agy login --no-browser` in a terminal.'
	fi
fi
exit 0
