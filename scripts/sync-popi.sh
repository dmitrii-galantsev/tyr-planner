#!/bin/bash
# Keeps popi.tech/hq in step with this repository's main branch and with Stoke Games' newest GameData.
# Runs on popi from the systemd unit tyr-planner-sync (server/tyr-planner-sync.service: hourly timer,
# and on every ./deploy.sh). The unit moves this checkout to origin/main before starting the script.
#
#   1. moves GameData to its newest upstream commit (popi does not wait for the submodule bump);
#   2. stops early if the code, the game data and data/ (community builds) are what is already live;
#   3. regenerates only the images that changed upstream since the pinned GameData (map art included);
#   4. appends ids of new tanks, shells and components to site/sharing.js (scripts/share-ids.mjs), and
#      when GameData's changelist moved since the last deploy, writes data/changes.json (what changed,
#      shown in the site's footer);
#   5. builds and runs the checks; if they fail, the live site stays as it is and the unit fails, so
#      journalctl shows why (and OnFailure= can notify, see server/tyr-planner-notify@.service);
#   6. publishes dist/ and the preview service, and restarts the service.
# Every run, success or failure, ends by writing $SITE_DIR/status.json (scripts/sync-status.mjs).
set -euo pipefail
cd "$(dirname "$0")/.."
SITE_DIR=${SITE_DIR:-/opt/data/www/hq}
EMBED_DIR=${EMBED_DIR:-$HOME/tyrhq-embed}
STATE=${STATE:-$HOME/.local/state/tyr-planner-sync}
mkdir -p "$STATE"
export GIT_LFS_SKIP_SMUDGE=1
LOG="$STATE/run.log" # this run's build and check output, for status.json's error
: > "$LOG"

key='' upstream_cl='' action='' failed='' stage='GameData update'
trap 'failed="$stage (line $LINENO: $BASH_COMMAND)"' ERR
write_status() {
  local status=$?
  SYNC_OK=$([ "$status" = 0 ] && echo 1 || echo 0) SYNC_STATUS=$status SYNC_ACTION=$action SYNC_KEY=$key \
    SYNC_FAILED=$failed SYNC_LOG=$LOG UPSTREAM_CL=$upstream_cl SITE_DIR=$SITE_DIR STATE=$STATE \
    node scripts/sync-status.mjs || true
  exit "$status"
}
trap write_status EXIT

git submodule update --init --quiet
pinned=$(git -C GameData rev-parse HEAD)
git -C GameData fetch --quiet origin main
latest=$(git -C GameData rev-parse FETCH_HEAD)
git -C GameData checkout --quiet --detach "$latest"
upstream_cl=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("GameData/generated/runtime.json", "utf8")).metadata?.sourceChangelist ?? "")' 2>/dev/null || true)

# data/changes.json is written below from GameData, so it is not part of what makes a deploy new
data_files=()
for f in data/*.json; do [ -e "$f" ] && [ "$f" != data/changes.json ] && data_files+=("$f"); done
data_hash=$({ [ ${#data_files[@]} = 0 ] || cat "${data_files[@]}"; } | sha256sum | cut -c1-16)
key="$(git rev-parse --short HEAD) $(git -C GameData rev-parse --short HEAD) $data_hash"
if [ "${FORCE:-0}" != 1 ] && [ "$(cat "$STATE/deployed" 2>/dev/null)" = "$key" ]; then
  action=up-to-date
  echo "up to date ($key)"
  exit 0
fi

stage=images
if [ "$latest" != "$pinned" ]; then
  mapfile -t changed < <(git -C GameData diff --name-only "$pinned" "$latest" -- \
    assets/images/vehicles assets/images/abilities assets/images/ammo assets/images/components \
    assets/images/talents assets/images/icons/alpha-program.png assets/images/maps)
  if [ ${#changed[@]} -gt 0 ]; then
    echo "GameData art changed upstream: ${#changed[@]} image(s)"
    git -C GameData lfs pull --include "$(IFS=,; echo "${changed[*]}")"
    python3 scripts/assets.py --only "${changed[@]}"
  fi
fi

# New tanks, shells and components get share-code ids (append-only), so they don't stop the deploy. The
# order popi gave them is kept in $STATE/share-ids.json; status.json lists the ones main does not have yet.
stage='share ids'
node scripts/share-ids.mjs --remember "$STATE/share-ids.json" 2>&1 | tee -a "$LOG"

# What changed since the GameData that was live, for the footer; kept until the changelist moves again.
previous=$(cat "$STATE/gamedata" 2>/dev/null || echo "$pinned")
if [ "$latest" != "$previous" ]; then
  node scripts/datadiff.mjs --from "$previous" --if-moved --out data/changes.json 2>&1 | tee -a "$LOG" \
    || echo "datadiff failed: data/changes.json left as it was" | tee -a "$LOG"
fi

stage=build
node scripts/build.mjs 2>&1 | tee -a "$LOG"
node scripts/check.mjs > "$STATE/check.log" 2>&1 || {
  cat "$STATE/check.log" >> "$LOG"
  cat "$STATE/check.log"
  failed='checks failed (npm test): popi.tech/hq left as it was'
  echo "$failed"
  exit 1
}

stage=publish
rsync -rltp --delete --exclude status.json --chmod=D755,F644 dist/ "$SITE_DIR/"
rsync -rltp --delete --exclude node_modules --chmod=D755,F644 server/ "$EMBED_DIR/"
(cd "$EMBED_DIR" && npm ci --omit=dev --no-audit --no-fund --silent)
sudo -n systemctl restart tyrhq-embed
echo "$key" > "$STATE/deployed"
echo "$latest" > "$STATE/gamedata"
action=deployed
echo "deployed $key: $(head -c 300 "$SITE_DIR/data.js" | grep -o '"changelist":[0-9]*')"
