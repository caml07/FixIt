#!/usr/bin/env bash
set -euo pipefail

# Intentionally never used from an uncommitted working tree or by this task.
if [[ "${1:-}" != "--publish" ]]; then
  echo "Refusing: pass --publish only after review and explicit release approval." >&2
  exit 2
fi
for name in EXPECTED_AWS_ACCOUNT_ID AWS_REGION FOUNDATION_STACK; do
  [[ -n "${!name:-}" ]] || { echo "Set $name outside the repository." >&2; exit 2; }
done
[[ "$EXPECTED_AWS_ACCOUNT_ID" =~ ^[0-9]{12}$ ]] || { echo "Invalid expected account ID." >&2; exit 2; }
branch="$(git branch --show-current)"
[[ "$branch" == "cloud/temporary-fargate-demo" ]] || { echo "Unexpected release branch: $branch" >&2; exit 2; }
[[ -z "$(git status --porcelain)" ]] || { echo "Release requires a clean, reviewed commit." >&2; exit 2; }
release="$(git rev-parse HEAD)"
[[ "$release" =~ ^[0-9a-f]{40}$ ]] || { echo "Cannot identify release commit." >&2; exit 2; }
platform=linux/amd64
docker_root="$(docker info --format '{{.DockerRootDir}}')"
require_build_space() {
  local path available
  for path in "$docker_root" "$PWD" /tmp; do
    available="$(df -Pk -- "$path" | awk 'NR == 2 {print $4}')"
    if [[ ! "$available" =~ ^[0-9]+$ ]] || (( available < 4 * 1024 * 1024 )); then
      echo "Publishing requires at least 4 GiB free on $path. Use a larger local Linux Docker host before retrying." >&2
      return 1
    fi
  done
}
require_build_space
account="$(aws sts get-caller-identity --query Account --output text --region "$AWS_REGION")"
[[ "$account" == "$EXPECTED_AWS_ACCOUNT_ID" ]] || { echo "AWS account mismatch; no publish performed." >&2; exit 2; }
echo "About to publish FixIt commit $release to account $account in $AWS_REGION."
read -r -p "Type the 12-digit account ID to confirm: " confirmed
[[ "$confirmed" == "$account" ]] || { echo "Confirmation mismatch." >&2; exit 2; }

repo_uri() {
  local output="$1"
  aws cloudformation describe-stacks --stack-name "$FOUNDATION_STACK" --region "$AWS_REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='${output}'].OutputValue | [0]" --output text
}
auth_repo="$(repo_uri AuthRepositoryUri)"
tickets_repo="$(repo_uri TicketsRepositoryUri)"
chat_repo="$(repo_uri ChatRepositoryUri)"
edge_repo="$(repo_uri EdgeRepositoryUri)"
for uri in "$auth_repo" "$tickets_repo" "$chat_repo" "$edge_repo"; do
  [[ "$uri" == "$account.dkr.ecr.$AWS_REGION.amazonaws.com/"* ]] || { echo "Unexpected ECR repository output." >&2; exit 2; }
done
web_bucket="$(repo_uri ReleaseBucketName)"
[[ -n "$web_bucket" && "$web_bucket" != "None" && "$web_bucket" != "null" ]] || {
  echo "Foundation has no ReleaseBucketName output." >&2
  exit 2
}
tag="$release"
prefix="releases/fixit/$release/web"
aws s3api list-objects-v2 --bucket "$web_bucket" --prefix "$prefix/" --max-keys 1 \
  --region "$AWS_REGION" >/dev/null
registry="${account}.dkr.ecr.${AWS_REGION}.amazonaws.com"
aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$registry"
scratch="$(mktemp -d /tmp/fixit-release.XXXXXXXX)"
builder="fixit-release-${scratch##*.}"
builder_active=false
cleanup() {
  if "$builder_active"; then
    docker buildx rm "$builder" >/dev/null || echo "Remove the release builder with: docker buildx rm $builder" >&2
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

isolated_build() {
  require_build_space
  docker buildx create --name "$builder" --driver docker-container >/dev/null
  builder_active=true
  docker buildx build --builder "$builder" --platform "$platform" "$@"
  # Removing this builder also removes its dedicated cache volume.
  docker buildx rm "$builder" >/dev/null
  builder_active=false
}

build_push() {
  local repository="$1" dockerfile="$2" image_tag="${3:-$tag}" context="${4:-.}"
  local lookup
  shift 4
  if lookup="$(aws ecr describe-images --repository-name "${repository#*/}" \
    --image-ids "imageTag=$image_tag" --region "$AWS_REGION" 2>&1)"; then
    printf 'Reusing immutable image %s:%s\n' "$repository" "$image_tag"
    return
  elif [[ "$lookup" != *"(ImageNotFoundException)"* ]]; then
    printf '%s\n' "$lookup" >&2
    return 1
  fi
  isolated_build --provenance=true --sbom=true \
    --file "$dockerfile" --tag "$repository:$image_tag" --push "$@" "$context"
}
build_push "$auth_repo" services/auth/Dockerfile "$tag" .
build_push "$auth_repo" services/auth/Dockerfile "$tag-migrate" . --target migrate
build_push "$auth_repo" infra/cloud/db-admin.Dockerfile "$tag-db-admin" .
build_push "$tickets_repo" services/tickets/Dockerfile "$tag" services/tickets
build_push "$chat_repo" services/chat/Dockerfile "$tag" services/chat
build_push "$chat_repo" infra/cloud/mongo.Dockerfile "$tag-mongo" .
build_push "$chat_repo" infra/cloud/nats.Dockerfile "$tag-nats" .
build_push "$edge_repo" infra/cloud/edge.Dockerfile "$tag" .

isolated_build --target web-export --output "type=local,dest=$scratch/web" \
  --file infra/cloud/edge.Dockerfile .
test -s "$scratch/web/index.html"
aws s3 sync "$scratch/web/assets" "s3://${web_bucket}/$prefix/assets/" \
  --cache-control 'public,max-age=31536000,immutable' --region "$AWS_REGION"
aws s3 sync "$scratch/web" "s3://${web_bucket}/$prefix/" --exclude 'assets/*' --exclude index.html \
  --cache-control 'no-cache' --region "$AWS_REGION"
aws s3 sync "$scratch/web" "s3://${web_bucket}/$prefix/" --exclude '*' --include index.html \
  --content-type text/html --cache-control 'no-cache,no-store,must-revalidate' --region "$AWS_REGION"
# The resume command accepts this marker only after every image and archive upload succeeds.
printf '%s\n' "$release" >"$scratch/published"
aws s3api put-object --bucket "$web_bucket" --key "$prefix/.published" --body "$scratch/published" \
  --metadata "release=$release" --content-type text/plain --region "$AWS_REGION" >/dev/null
printf 'Published %s and completed s3://%s/%s/\n' "$release" "$web_bucket" "$prefix"
