#!/usr/bin/env bash
# Update the deployment: deploy files from Git, then images, then containers.
#
# 1. `git pull --ff-only` of the cloned repository (stops on any failure).
# 2. `docker compose pull` + `docker compose up -d --remove-orphans`.
# 3. Recreate the services that bind-mount a single file (e.g. nginx.conf) when
#    that file differs from the one last applied by this script.
# 4. Remove the site's images that lost their tag to the pulled ones. They pile
#    up otherwise, about 130 MB per deployment.
#
# Why step 3: a file mounted on its own is bound to its inode. `git pull`
# replaces the file (new inode), so the container keeps the old content, even
# after `nginx -s reload`. Only recreating the container picks up the new file.
#
# Safe to run again: the fingerprints of the applied files are written to
# .mounts.sha256 only once the services are recreated, so a failed run is
# retried on the next one.
#
# Environment:
#   UPDATE_SKIP_PULL=1   skip the git pull (deploy files not under Git)
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
SELF="$DEPLOY_DIR/$(basename "$0")"
STATE_FILE="$DEPLOY_DIR/.mounts.sha256"
# Label set on the site's images by .github/workflows/docker-publish.yml.
IMAGE_LABEL="org.opencontainers.image.source=https://github.com/VEAF/website-2026"

die() {
    echo "update.sh: $*" >&2
    exit 1
}

# Pull the deploy files. Re-runs the new update.sh when the pull changed it.
git_pull() {
    local repo branch before after self_before self_after
    repo="$(git -C "$DEPLOY_DIR" rev-parse --show-toplevel 2>/dev/null)" \
        || die "$DEPLOY_DIR is not in a Git clone; set UPDATE_SKIP_PULL=1 to update the images only."
    branch="$(git -C "$repo" symbolic-ref --quiet --short HEAD)" \
        || die "the clone in $repo is not on a branch (detached HEAD, e.g. a tag): run 'git -C $repo switch main', then update.sh again."

    self_before="$(sha256sum "$SELF" | cut -d' ' -f1)"
    before="$(git -C "$repo" rev-parse HEAD)"
    echo "==> git pull --ff-only ($repo, branch $branch)"
    if ! GIT_TERMINAL_PROMPT=0 git -C "$repo" pull --ff-only; then
        cat >&2 <<EOF
update.sh: git pull failed, nothing deployed. Usual causes:
  - local changes: 'git -C $repo status' (keep them with 'git stash', or drop them with 'git checkout -- <file>');
  - the local branch has diverged from origin/$branch: 'git -C $repo log --oneline origin/$branch...HEAD';
  - no network or GitHub down: try again later.
EOF
        exit 1
    fi
    after="$(git -C "$repo" rev-parse HEAD)"
    if [ "$before" = "$after" ]; then
        echo "    already up to date ($(git -C "$repo" log -1 --format='%h %s'))"
    else
        echo "    $(git -C "$repo" rev-parse --short "$before") -> $(git -C "$repo" log -1 --format='%h %s')"
    fi

    self_after="$(sha256sum "$SELF" | cut -d' ' -f1)"
    if [ "$self_before" != "$self_after" ]; then
        echo "==> update.sh changed with the pull, running the new version"
        UPDATE_SKIP_PULL=1 exec bash "$SELF" "$@"
    fi
}

# Print "service<TAB>path" for each "./path" bind mount of the compose files.
# Reads the short syntax (- ./a:/b:ro) and the long one (source: ./a).
list_mounts() {
    local f
    for f in docker-compose.yml docker-compose.override.yml; do
        [ -f "$DEPLOY_DIR/$f" ] || continue
        awk '
            /^[[:space:]]*#/ { next }
            /^services:/ { in_services = 1; next }
            /^[^[:space:]]/ { in_services = 0; next }
            !in_services { next }
            /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ {
                service = $1; sub(/:$/, "", service); next
            }
            {
                line = $0
                if (match(line, /^[[:space:]]*-[[:space:]]*["\047]?\.\//) \
                    || match(line, /^[[:space:]]*source:[[:space:]]*["\047]?\.\//)) {
                    src = substr(line, RLENGTH - 1)
                    sub(/:.*/, "", src)
                    gsub(/["\047[:space:]]/, "", src)
                    if (service != "") print service "\t" src
                }
            }
        ' "$DEPLOY_DIR/$f"
    done | sort -u
}

# Print "service<TAB>path<TAB>sha256" for each mounted regular file.
# Directories are left out: a directory mount sees the new files.
mount_fingerprints() {
    local service path
    while IFS=$'\t' read -r service path; do
        [ -f "$DEPLOY_DIR/$path" ] || continue
        printf '%s\t%s\t%s\n' "$service" "$path" "$(sha256sum "$DEPLOY_DIR/$path" | cut -d' ' -f1)"
    done < <(list_mounts)
}

# Print the lines of stdin whose first field is the service $1.
lines_of() {
    awk -F '\t' -v s="$1" '$1 == s'
}

# Remove the untagged images of the site. The label leaves the other projects of
# the host alone, and Docker never prunes an image that a container uses.
# The site is already up to date here: a failure only warns.
prune_old_images() {
    echo "==> docker image prune (old images of the site)"
    docker image prune --force --filter "label=$IMAGE_LABEL" \
        || echo "update.sh: the old images could not be removed, the update itself is done." >&2
}

main() {
    cd "$DEPLOY_DIR"

    if [ "${UPDATE_SKIP_PULL:-0}" != "1" ]; then
        git_pull "$@"
    fi

    echo "==> docker compose pull"
    docker compose pull
    echo "==> docker compose up -d --remove-orphans"
    docker compose up -d --remove-orphans

    local current previous active service to_recreate=()
    current="$(mount_fingerprints)"
    previous="$(cat "$STATE_FILE" 2>/dev/null || true)"
    active="$(docker compose config --services)"
    while IFS= read -r service; do
        [ -n "$service" ] || continue
        # Services of an inactive profile are not running: nothing to recreate.
        grep -qxF "$service" <<<"$active" || continue
        if [ "$(lines_of "$service" <<<"$current")" != "$(lines_of "$service" <<<"$previous")" ]; then
            to_recreate+=("$service")
        fi
    done < <(cut -f1 <<<"$current" | sort -u)

    if [ "${#to_recreate[@]}" -gt 0 ]; then
        echo "==> mounted file changed, recreating: ${to_recreate[*]}"
        docker compose up -d --no-deps --force-recreate "${to_recreate[@]}"
    else
        echo "==> mounted files unchanged, no container to recreate"
    fi

    printf '%s\n' "$current" >"$STATE_FILE.tmp"
    mv "$STATE_FILE.tmp" "$STATE_FILE"

    prune_old_images
}

main "$@"
exit
