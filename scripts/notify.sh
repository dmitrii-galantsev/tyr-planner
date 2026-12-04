#!/bin/bash
# Reports a failed systemd unit: POSTs "<unit> failed on <host>" and the unit's last 30 journal lines to
# $NOTIFY_URL. Started by server/tyr-planner-notify@.service (OnFailure= of tyr-planner-sync).
#   Discord webhook (discord.com/api/webhooks/...): JSON {"content": ...}
#   Slack webhook (hooks.slack.com/...):             JSON {"text": ...}
#   anything else (ntfy.sh/<topic>, a custom hook):  the text as a plain body, with a Title header
# Usage: notify.sh <unit>   (NOTIFY_URL from the environment; unset: nothing is sent)
set -uo pipefail
unit=${1:?usage: notify.sh <unit>}
if [ -z "${NOTIFY_URL:-}" ]; then
  echo "NOTIFY_URL is not set (/etc/tyr-planner/notify.env): no notification for $unit"
  exit 0
fi
text="$unit failed on $(hostname)
$(journalctl -u "$unit" -n 30 --no-pager -o cat 2>&1 | tail -c 1700)
status: https://popi.tech/hq/status.json"
json() { # {"<field>": "```<text>```"}
  TEXT=$text node -e 'process.stdout.write(JSON.stringify({ [process.argv[1]]: "```\n" + process.env.TEXT + "\n```" }))' "$1"
}
case "$NOTIFY_URL" in
  https://discord.com/api/webhooks/* | https://discordapp.com/api/webhooks/* | https://*.discord.com/api/webhooks/*)
    json content | curl -fsS -m 20 -H 'Content-Type: application/json' --data-binary @- "$NOTIFY_URL" ;;
  https://hooks.slack.com/*)
    json text | curl -fsS -m 20 -H 'Content-Type: application/json' --data-binary @- "$NOTIFY_URL" ;;
  *)
    printf '%s' "$text" | curl -fsS -m 20 -H "Title: $unit failed" -H 'Content-Type: text/plain; charset=utf-8' --data-binary @- "$NOTIFY_URL" ;;
esac
