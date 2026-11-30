#!/bin/sh
# Start nginx only after the API is up, so a deploy of both services at once
# doesn't leave the web serving before its upstream is ready (Railway deploys
# them in parallel and has no "start B after A" setting).
#
# Waits for ${API_UPSTREAM}/health to answer, then WEB_START_DELAY more
# seconds, then hands over to the stock nginx entrypoint (which fills in
# ${API_UPSTREAM} in the config template). If the API never answers within
# API_WAIT_TIMEOUT seconds, nginx starts anyway: the static site still works
# and the old container keeps serving until this one is up.
set -u

delay="${WEB_START_DELAY:-10}"
timeout="${API_WAIT_TIMEOUT:-120}"
url="${API_UPSTREAM:-}"

if [ -n "$url" ]; then
  url="${url%/}/health"
  echo "wait-for-api: waiting for $url (up to ${timeout}s)"
  waited=0
  until curl -fsS -o /dev/null --max-time 3 "$url"; do
    if [ "$waited" -ge "$timeout" ]; then
      echo "wait-for-api: API not ready after ${timeout}s, starting nginx anyway"
      delay=0
      break
    fi
    sleep 2
    waited=$((waited + 2))
  done
  [ "$delay" -gt 0 ] && echo "wait-for-api: API is up, starting nginx in ${delay}s" && sleep "$delay"
else
  echo "wait-for-api: API_UPSTREAM not set, starting nginx now"
fi

exec /docker-entrypoint.sh "$@"
