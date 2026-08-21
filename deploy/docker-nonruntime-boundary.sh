#!/usr/bin/env bash

BOBY_NONRUNTIME_DOCKER_HOST="${BOBY_BUILD_DOCKER_HOST:-${DOCKER_HOST:-unix:///run/user/1000/docker.sock}}"
if [[ "$BOBY_NONRUNTIME_DOCKER_HOST" == unix://*/boby-docker/* ]]; then
  echo "ERREUR: le daemon runtime Boby dédié est interdit à cet outil Docker." >&2
  exit 1
fi
printf '%s\n' "$BOBY_NONRUNTIME_DOCKER_HOST"
