#!/usr/bin/env bash
# Updates the app from git, rebuilds it, and restarts its systemd unit if
# anything changed. If the update or the build fails, the old version keeps
# running.
#
# Usage: sudo ./deploy.sh [unit]
#
# The unit is only needed if the script cannot find it. It looks for a unit
# named <anything>@<this folder's name>.service that works in this folder.
set -euo pipefail

fail() {
  echo "deploy: $*" >&2
  exit 1
}

find_unit() {
  local dir=$1 unit found=()
  while read -r unit; do
    if [[ $(systemctl show --property=WorkingDirectory --value "$unit") == "$dir" ]]; then
      found+=("$unit")
    fi
  done < <(systemctl list-units --all --plain --no-legend "*@${dir##*/}.service" | awk '{print $1}')
  [[ ${#found[@]} -eq 1 ]] || fail "found ${#found[@]} units for $dir; name the unit: $0 <unit>"
  echo "${found[0]}"
}

# What runs now, or what would run: the image and the compose settings.
running() {
  local container
  container=$(docker compose ps --quiet notes)
  [[ -z $container ]] ||
    docker inspect --format '{{.Image}} {{index .Config.Labels "com.docker.compose.config-hash"}}' "$container"
}
wanted() {
  local image hash
  image=$(docker compose config --images notes)
  hash=$(docker compose config --hash notes)
  echo "$(docker image inspect --format '{{.Id}}' "$image") ${hash##* }"
}

# "running 0" for a container that has been up since its first start.
state() {
  docker compose ps --quiet notes | xargs -r docker inspect --format '{{.State.Status}} {{.RestartCount}}'
}

main() {
  [[ $EUID -eq 0 ]] || fail "run this with sudo"
  local dir unit owner before target
  dir=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")
  cd "$dir"
  unit=${1:-$(find_unit "$dir")}

  # Git refuses to work in another user's folder, so run it as the owner.
  owner=$(stat --format=%U .)
  if [[ $owner == root ]]; then
    git pull --ff-only
  else
    runuser --user "$owner" -- git pull --ff-only
  fi
  # Attestations hold the build time, so with them every build is a new image.
  BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker compose build

  before=$(running)
  target=$(wanted)
  if [[ $before == "$target" && $(state) == "running 0" ]]; then
    echo "Nothing changed."
    return
  fi

  echo "Restarting $unit"
  systemctl restart "$unit"
  for _ in {1..30}; do
    sleep 1
    [[ $(running) == "$target" ]] || continue
    # Docker keeps restarting a container that stops, for example because of a
    # wrong setting, so see whether this one stays up.
    sleep 4
    [[ $(state) == "running 0" ]] || break
    [[ -z $before || ${before%% *} == "${target%% *}" ]] || docker image rm "${before%% *}" >/dev/null 2>&1 || true
    echo "Running $(git -c safe.directory="$dir" log -1 --format='%h %s')"
    return
  done
  fail "the new version did not start; see: docker compose logs notes"
}

# Bash reads scripts as it runs them, and the pull can replace this file, so
# everything is loaded before it starts.
main "$@"
exit
