#!/bin/sh
# commons-sweep, once a day at a random time, on the home router.
#
# cron calls this every 15 minutes. The first call of a day picks the day's
# time, at random inside the window set in the panel (06:00 to 21:00 unless
# changed there: never near the 04:40 update of the AdGuard lists, when memory
# is short), and writes it down. Every call after
# that runs the sweep once that time has passed, unless today's run is
# already done. A run is done when it finished; one that could not start
# (no internet, Commons down, a refused sign-in) is tried again at the next
# call, four times a day at most.
#
# Written to the flash, not to /tmp, so a reboot in the middle of the day
# keeps the day's time and whether it ran.
#
#     run.sh            what cron calls
#     run.sh --now ...  run straight away, by hand; extra arguments go to the
#                       runner (--dry-run). Does not count as the day's run.
#     run.sh --today    run straight away as the day's run (the panel's button)
#     run.sh --status   the day's time and whether it ran
#
# Settings, written by the panel page (Applications > Commons Sweep), in
# /etc/config/commonssweep, section main: enabled, the parts fpc qi vi file
# queue talk sdc report (1 or 0 each), window_from and window_to (HH:MM), dry_run. A missing
# option is its default: on, every part but sdc, 06:00 to 21:00, not a dry run.
DIR=/root/commons-sweep
TODAY=$(date +%F)
LOG=$DIR/logs/$TODAY.log
PLAN=$DIR/state.plan       # "<date> <epoch of the day's time>"
DONE=$DIR/state.done       # date of the last finished run
TRIES=$DIR/state.tries     # "<date> <attempts>"
LOCK=$DIR/.lock
MAX_TRIES=4
mkdir -p $DIR/logs

opt() {
	v=$(uci -q get commonssweep.main.$1)
	echo ${v:-$2}
}
minutes() {
	echo $1 | awk -F: '{ print $1 * 60 + $2 }'
}
FROM=$(opt window_from 06:00)
TO=$(opt window_to 21:00)
PARTS=""
for p in fpc qi vi file queue talk sdc report; do
	# sdc writes to structured data and is off until it is turned on.
	[ $p = sdc ] && on=0 || on=1
	[ "$(opt $p $on)" = 1 ] && PARTS="$PARTS${PARTS:+,}$p"
done
# "none" rather than nothing: an empty --parts would be read as no --parts, every part.
EXTRA="--parts ${PARTS:-none}"
[ "$(opt dry_run 0)" = 1 ] && EXTRA="$EXTRA --dry-run"

say() {
	echo "$(date '+%F %T') $*" >> $LOG
}

plan_time() {
	set -- $(cat $PLAN 2>/dev/null)
	if [ "$1" != "$TODAY" ]; then
		start=$(date -d "$TODAY $FROM" +%s)
		span=$(( ( $(minutes $TO) - $(minutes $FROM) ) * 60 ))
		# The QI and VI caps count UTC days, so a run after 00:00 UTC spends
		# tomorrow's and leaves tomorrow's run nothing to nominate. The time
		# picked leaves the retries room before it.
		last=$(( ( start / 86400 + 1 ) * 86400 - 5400 ))
		[ $(( start + span )) -gt $last ] && span=$(( last - start ))
		[ $span -lt 60 ] && span=60
		at=$(( start + $(awk -v s=$span 'BEGIN { srand(); print int(rand() * s) }') ))
		echo "$TODAY $at" > $PLAN
		say "today's run planned for $(date -d @$at '+%H:%M')"
		find $DIR/logs -name '*.log' -mtime +30 -delete 2>/dev/null
		set -- $TODAY $at
	fi
	echo $2
}

run() {
	if [ ! -s $DIR/credentials ]; then
		say "no $DIR/credentials: nothing run"
		return 1
	fi
	# One run at a time. A lock left by a run killed with the power is older
	# than any real run (they stop at one hour), and is taken over.
	if ! mkdir $LOCK 2>/dev/null; then
		if [ -n "$(find $LOCK -maxdepth 0 -mmin +70 2>/dev/null)" ]; then
			rm -f $LOCK/pid; rmdir $LOCK && mkdir $LOCK || return 1
		else
			say "another run is going: nothing run"
			return 3
		fi
	fi
	echo $$ > $LOCK/pid
	timeout 3600 nice -n 10 node --max-old-space-size=128 $DIR/sweep-headless.js \
		--credentials $DIR/credentials "$@" >> $LOG 2>&1
	code=$?
	rm -f $LOCK/pid
	rmdir $LOCK
	say "exit $code"
	return $code
}

case "$1" in
--status)
	at=$(plan_time)
	echo "today ($TODAY): planned for $(date -d @$at '+%H:%M'), last finished run: $(cat $DONE 2>/dev/null || echo never), tries today: $(awk -v d=$TODAY '$1 == d { print $2 }' $TRIES 2>/dev/null)"
	exit 0
	;;
--now)
	shift
	run "$@"
	exit $?
	;;
--today)
	plan_time > /dev/null
	say "today's run, asked for from the panel"
	run $EXTRA
	code=$?
	if [ $code -eq 0 ] || [ $code -eq 2 ]; then
		echo $TODAY > $DONE
	fi
	exit $code
	;;
esac

[ "$(opt enabled 1)" = 1 ] || exit 0
[ -n "$PARTS" ] || exit 0

at=$(plan_time)
[ "$(cat $DONE 2>/dev/null)" = "$TODAY" ] && exit 0
[ $(date +%s) -lt $at ] && exit 0

# A run still going, or one killed with the power until its lock is old, is
# not an attempt: counted, four calls in a row would spend the day.
[ -d $LOCK ] && [ -z "$(find $LOCK -maxdepth 0 -mmin +70 2>/dev/null)" ] && exit 0

set -- $(cat $TRIES 2>/dev/null)
n=0
[ "$1" = "$TODAY" ] && n=$2
if [ $n -ge $MAX_TRIES ]; then
	exit 0
fi
echo "$TODAY $(( n + 1 ))" > $TRIES
say "today's run, attempt $(( n + 1 )) of $MAX_TRIES"
run $EXTRA
code=$?
# 0: finished. 2: finished, with a part that reported an error, which is
# logged and is not cured by running again the same day.
if [ $code -eq 0 ] || [ $code -eq 2 ]; then
	echo $TODAY > $DONE
elif [ $(( n + 1 )) -ge $MAX_TRIES ]; then
	say "gave up for today after $MAX_TRIES attempts; tomorrow it starts again"
fi
