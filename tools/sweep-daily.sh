#!/bin/sh
# commons-sweep, once a day at a random time.
# cron starts this at 06:00; it waits a random 0 to 15 h first, so the run
# lands anywhere between 06:00 and 21:00, a different time each day, and
# never near the 04:40 update of the AdGuard lists, when memory is short.
# --now skips the wait (for a test by hand).
DIR=/root/commons-sweep
LOG=$DIR/logs/$(date +%Y-%m-%d).log
LOCK=$DIR/.lock
mkdir -p $DIR/logs
find $DIR/logs -name '*.log' -mtime +30 -delete 2>/dev/null

if [ "$1" = "--now" ]; then
	shift
else
	DELAY=$(awk 'BEGIN { srand(); print int(rand() * 54000) }')
	echo "$(date '+%F %T') waiting $DELAY s (run at $(date -d @$(( $(date +%s) + DELAY )) '+%H:%M' 2>/dev/null))" >> $LOG
	sleep $DELAY
fi

if [ ! -s $DIR/credentials ]; then
	echo "$(date '+%F %T') no $DIR/credentials yet: nothing run" >> $LOG
	exit 0
fi
# One run at a time: a run by hand while the daily one is going waits for nothing.
if ! mkdir $LOCK 2>/dev/null; then
	echo "$(date '+%F %T') another run is going: nothing run" >> $LOG
	exit 0
fi
trap 'rmdir $LOCK' EXIT INT TERM
timeout 3600 nice -n 10 node --max-old-space-size=128 $DIR/sweep-headless.js \
	--credentials $DIR/credentials "$@" >> $LOG 2>&1
echo "$(date '+%F %T') exit $?" >> $LOG
