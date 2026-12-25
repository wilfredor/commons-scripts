#!/bin/bash
# Installs or updates the Commons Sweep page and the daily run on the GL.iNet router.
# Runs on a computer with ssh access to it:  router/install.sh [root@192.168.8.1]
# What it replaces is copied to /root/backup-<date>-commonssweep/ on the router. The settings
# (/etc/config/commonssweep), the credentials and the connections are never overwritten.
set -euo pipefail
ROUTER=${1:-root@192.168.8.1}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(dirname "$HERE")
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/commonssweep-stage.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/usr/lib/oui-httpd/rpc" "$STAGE/www/views" "$STAGE/www/i18n" "$STAGE/usr/share/oui/menu.d" \
	"$STAGE/root/commons-sweep" "$STAGE/etc/config"
cp "$HERE/commonssweep.lua" "$STAGE/usr/lib/oui-httpd/rpc/commonssweep"
gzip -9 -n -c < "$HERE/gl-sdk4-ui-commonssweep.common.js" > "$STAGE/www/views/gl-sdk4-ui-commonssweep.common.js.gz"
cp "$HERE/commonssweep.json" "$STAGE/usr/share/oui/menu.d/commonssweep.json"
mkdir -p "$STAGE/usr/share/gl-validator.d"
cp "$HERE/commonssweep.validator.lua" "$STAGE/usr/share/gl-validator.d/commonssweep.lua"
cp "$HERE"/i18n/*.json "$STAGE/www/i18n/"
cp "$REPO/tools/sweep-headless.js" "$STAGE/root/commons-sweep/sweep-headless.js"
cp "$REPO/tools/sweep-notify.js" "$STAGE/root/commons-sweep/sweep-notify.js"
cp "$REPO/tools/sweep-daily.sh" "$STAGE/root/commons-sweep/run.sh"
printf "config main 'main'\n\toption enabled '1'\n\toption window_from '06:00'\n\toption window_to '21:00'\n\toption dry_run '0'\n" \
	> "$STAGE/etc/config/commonssweep"
for p in fpc qi vi file queue talk report; do printf "\toption %s '1'\n" $p >> "$STAGE/etc/config/commonssweep"; done

(cd "$STAGE" && COPYFILE_DISABLE=1 tar -cf - .) |
	ssh -o BatchMode=yes "$ROUTER" 'rm -rf /tmp/cs-stage && mkdir /tmp/cs-stage && tar -xf - -C /tmp/cs-stage'
ssh -o BatchMode=yes "$ROUTER" '
set -e
S=/tmp/cs-stage
trap "rm -rf $S" EXIT
command -v node > /dev/null || { echo "node is missing: opkg update && opkg install node" >&2; exit 1; }
BK=/root/backup-$(date +%Y%m%d-%H%M%S)-commonssweep
mkdir -p "$BK" /root/commons-sweep/logs
chmod 700 /root/commons-sweep
cp -p /etc/crontabs/root "$BK/_etc_crontabs_root"
cd "$S"
find . -type f | sort | while read -r f; do
	d=${f#.}
	if [ "$d" = /etc/config/commonssweep ] && [ -e "$d" ]; then echo "kept $d"; continue; fi
	if [ -e "$d" ]; then cp -p "$d" "$BK/$(echo "$d" | tr / _)"; fi
	case "$d" in /root/commons-sweep/run.sh) m=700 ;; /root/commons-sweep/*) m=600 ;; *) m=644 ;; esac
	cp "$f" "$d.new" && chown root:root "$d.new" && chmod "$m" "$d.new" && mv "$d.new" "$d"
	echo "installed $d"
done
sed -i "\#/root/commons-sweep/#d" /etc/crontabs/root
echo "*/15 * * * * /root/commons-sweep/run.sh" >> /etc/crontabs/root
/etc/init.d/cron restart
# nginx keeps the Lua modules in memory and reload does not let go of them: HUP to the master.
m=$(ps w | awk "/[n]ginx: master/ {print \$1}")
if [ -n "$m" ]; then kill -HUP "$m"; fi
[ -s /root/commons-sweep/credentials ] || echo "note No /root/commons-sweep/credentials yet: nothing runs until it is there."
echo "copies in $BK"
'
