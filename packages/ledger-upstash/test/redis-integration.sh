#!/bin/sh
set -eu
r='redis-cli -s /tmp/redis.sock --raw'
redis-server --port 0 --unixsocket /tmp/redis.sock --save '' --appendonly no --daemonize yes >/dev/null
n=0; until $r PING 2>/dev/null | grep -q PONG; do n=$((n+1)); [ "$n" -lt 100 ] || { echo 'redis did not start' >&2; exit 1; }; sleep 0.1; done
rm -f /tmp/result-* /tmp/confirm-* /tmp/claim-*
intent='aegis:{test}:intent:'
spent='aegis:{test}:spent:2026-12-04'
pending='aegis:{test}:pending'
latch='aegis:{test}:latch'
fp=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
for i in 1 2 3 4 5 6 7 8; do
  $r --eval /input/reserve.lua "${intent}${i}" "$spent" "$pending" "$latch" , "$fp" 10 10 >"/tmp/result-$i" &
done
wait
[ "$(cat /tmp/result-* | wc -l)" = 8 ]
[ "$(cat /tmp/result-* | sort | uniq -c | awk '$2=="RESERVED" {print $1}')" = 1 ]
[ "$($r GET "$pending")" = 10 ]
winner=''
for i in 1 2 3 4 5 6 7 8; do [ "$(cat "/tmp/result-$i")" = RESERVED ] && winner=$i; done
[ "$($r --eval /input/claim.lua "${intent}${winner}" "$latch" , "$fp" worker)" = CLAIMED ]
$r SET "$spent" 1.0 >/dev/null
result=$($r --eval /input/confirm.lua "${intent}${winner}" "$spent" "$pending" "$latch" , 8 2026-12-04)
[ "$result" = 'ERR LEDGER_CORRUPT' ]
[ "$($r GET "$pending")" = 10 ]
$r SET "$spent" 0 >/dev/null
for i in 1 2 3 4 5 6 7 8; do
  $r --eval /input/confirm.lua "${intent}${winner}" "$spent" "$pending" "$latch" , 8 2026-12-04 >"/tmp/confirm-$i" &
done
wait
[ "$(cat /tmp/confirm-* | wc -l)" = 8 ]
[ "$(cat /tmp/confirm-* | sort | uniq -c | awk '$2=="CONFIRMED" {print $1}')" = 1 ]
[ "$(cat /tmp/confirm-* | sort | uniq -c | awk '$2=="ALREADY_CONFIRMED" {print $1}')" = 7 ]
[ "$($r GET "$pending")" = 0 ]
[ "$($r GET "$spent")" = 8 ]
nextspent='aegis:{test}:spent:2026-12-05'
[ "$($r --eval /input/reserve.lua "${intent}pending" "$spent" "$pending" "$latch" , "$fp" 2 10)" = RESERVED ]
[ "$($r --eval /input/reserve.lua "${intent}next" "$nextspent" "$pending" "$latch" , "$fp" 9 10)" = EXCEEDS_BUDGET ]
[ "$($r --eval /input/release.lua "${intent}pending" "$pending" "$latch")" = RELEASED ]
[ "$($r --eval /input/release.lua "${intent}pending" "$pending" "$latch")" = ALREADY_RELEASED ]
[ "$($r GET "$pending")" = 0 ]
# --- atomic sign claim ---
c='aegis:{test}:intent:claim'
[ "$($r --eval /input/reserve.lua "${c}1" "$spent" "$pending" "$latch" , "$fp" 2 10)" = RESERVED ]
[ "$($r --eval /input/claim.lua "${c}1" "$latch" , bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb w0)" = FINGERPRINT_MISMATCH ]
[ "$($r --eval /input/claim.lua "${c}missing" "$latch" , "$fp" w0)" = NOT_FOUND ]
rm -f /tmp/claim-*
for i in 1 2 3 4 5 6 7 8; do
  $r --eval /input/claim.lua "${c}1" "$latch" , "$fp" "w$i" >"/tmp/claim-$i" &
done
wait
[ "$(cat /tmp/claim-* | wc -l)" = 8 ]
[ "$(cat /tmp/claim-* | sort | uniq -c | awk '$2=="CLAIMED" {print $1}')" = 1 ]
[ "$(cat /tmp/claim-* | sort | uniq -c | awk '$2=="ALREADY_CLAIMED" {print $1}')" = 7 ]
[ "$($r HGET "${c}1" st)" = S ]
[ "$($r --eval /input/claim.lua "${c}1" "$latch" , "$fp" w1)" = ALREADY_CLAIMED ]
[ "$($r GET "$pending")" = 2 ]
[ "$($r --eval /input/reserve.lua "${c}1" "$spent" "$pending" "$latch" , "$fp" 2 10)" = DUPLICATE_SAME ]
# settle from SIGNING
[ "$($r --eval /input/release.lua "${c}1" "$pending" "$latch")" = RELEASED ]
[ "$($r GET "$pending")" = 0 ]
[ "$($r --eval /input/claim.lua "${c}1" "$latch" , "$fp" w9)" = NOT_RESERVED ]
[ "$($r --eval /input/reserve.lua "${c}2" "$spent" "$pending" "$latch" , "$fp" 2 10)" = RESERVED ]
[ "$($r --eval /input/claim.lua "${c}2" "$latch" , "$fp" w1)" = CLAIMED ]
[ "$($r --eval /input/confirm.lua "${c}2" "$spent" "$pending" "$latch" , 2 2026-12-04)" = CONFIRMED ]
[ "$($r GET "$pending")" = 0 ]
[ "$($r GET "$spent")" = 10 ]
# a latch beats a still-RESERVED hold
[ "$($r --eval /input/reserve.lua "${c}3" "$nextspent" "$pending" "$latch" , "$fp" 2 10)" = RESERVED ]
$r SET "$latch" 1 >/dev/null
[ "$($r --eval /input/claim.lua "${c}3" "$latch" , "$fp" w1)" = LATCHED ]
[ "$($r HGET "${c}3" st)" = R ]
printf '%s\n' 'Redis Lua integration checks passed'
