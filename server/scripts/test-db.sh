#!/bin/sh
set -eu

# Run against a disposable cluster accessible only via a private Unix socket.
dir=$(mktemp -d /tmp/tomato-pg.XXXXXXXX)
initdb -D "$dir/data" --auth-local=trust --auth-host=reject --no-locale -E UTF8 > /dev/null
pg_ctl -D "$dir/data" -l "$dir/log" -o "-k $dir -c listen_addresses=''" -w start
trap 'pg_ctl -D "$dir/data" -m fast -w stop && rm -rf "$dir"' EXIT

export DIRECT_URL="postgresql://$(id -un)@localhost/postgres?host=$dir"
npm run db:migrate
psql -X -h "$dir" -U "$(id -un)" -d postgres -v ON_ERROR_STOP=1 -f tests/integration/constraints.sql
