set -eu
export WRANGLER_SEND_METRICS=false
node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 8876 --var ORIGIN:http://localhost:8876 --var 'CALLBACKS:["https://example.org/cb"]' --var OWNER_KEY:xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx --log-level error &
pid=$!
trap 'kill "$pid"' EXIT
sleep 4
node smoke.mjs
