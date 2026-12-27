#!/bin/bash
# Downloads the imright.com database archive (@GIGABYTES@ GB, @COUNT@ files) and checks every file.
# Stop it whenever you like: running it again carries on where it was. The links in it last 7 days
# and give access to the data, so don't share this file.
#   bash download.sh [folder]     (default: ~/claude/imright-db-archive)
set -u
DEST="${1:-$HOME/claude/imright-db-archive}"
list=$(mktemp); trap 'rm -f "$list"' EXIT
sed '1,/^#FILES$/d' "$0" > "$list" # before the cd below: $0 may be a relative path
[ -s "$list" ] || { echo "This script has no file list; get it again."; exit 1; }
mkdir -p "$DEST" && chmod 700 "$DEST" && cd "$DEST" || exit 1
free=$(($(df -Pk . | awk 'NR==2 {print $4}') / 1000000))
have=$(($(du -sk . | awk '{print $1}') / 1000000))
if [ $((free + have)) -lt $((@GIGABYTES@ + 5)) ]; then
  echo "This needs @GIGABYTES@ GB and the disk has $free GB free. Nothing was downloaded."; exit 1
fi

fetch() {
  local sum=$1 size=$2 name=$3 url=$4 try
  [ -f "$name" ] && return 0
  mkdir -p "$(dirname "$name")"
  for try in 1 2 3 4 5; do
    curl -fsS --retry 5 --connect-timeout 30 -C - -o "$name.part" "$url"
    [ $? = 33 ] && rm -f "$name.part" # it can't be resumed: from the start, then
    if [ "$(wc -c < "$name.part" 2>/dev/null | tr -d ' ')" = "$size" ]; then
      if [ "$( (shasum -a 256 "$name.part" 2>/dev/null || sha256sum "$name.part") | cut -d' ' -f1)" = "$sum" ]; then
        mv "$name.part" "$name"; echo "$(find . -type f ! -name '*.part' | wc -l | tr -d ' ')/@COUNT@  $name"; return 0
      fi
      rm -f "$name.part"
    fi
    sleep $((try * 3))
  done
  echo "FAILED $name"; return 1
}
export -f fetch
command -v caffeinate >/dev/null && caffeinate -i -w $$ &
xargs -P 6 -L 1 bash -c 'fetch "$@"' _ < "$list"

missing=0
while read -r _ _ name _; do [ -f "$name" ] || { echo "missing: $name"; missing=$((missing + 1)); }; done < "$list"
if [ "$missing" = 0 ]; then echo "COMPLETE: all @COUNT@ files are in $DEST and their checksums are right."
else echo "$missing files are still missing. Run this again to get them."; exit 1; fi
exit 0
#FILES
@FILES@
