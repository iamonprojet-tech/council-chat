#!/bin/sh
set -eu

node_bin=$1
worker_path=$2
first_input=$3
second_input=$4
barrier_path=$5

"$node_bin" --experimental-strip-types "$worker_path" "$first_input" &
first_pid=$!
"$node_bin" --experimental-strip-types "$worker_path" "$second_input" &
second_pid=$!
: >"$barrier_path"
wait "$first_pid"
wait "$second_pid"
