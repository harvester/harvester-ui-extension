#!/bin/bash
set -e

TAG="$1"

if [[ ! "$TAG" =~ ^v?([0-9]+)\.([0-9]+)\.0$ ]]; then
  echo "Usage: $0 <vX.Y.0>"
  echo "Example: $0 vX.Y.0"
  exit 1
fi

MAJOR="${BASH_REMATCH[1]}"
MINOR="${BASH_REMATCH[2]}"
NEXT_MINOR="${MAJOR}.$((MINOR + 1)).0"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

CURRENT="$(node -p "require('$ROOT_DIR/package.json').version")"
CURRENT="${CURRENT%%-*}"

if [[ "$(printf '%s\n%s\n' "$CURRENT" "$NEXT_MINOR" | sort -V | tail -n 1)" == "$CURRENT" ]]; then
  echo "package.json is already at ${CURRENT}, not moving to ${NEXT_MINOR}-dev"
  exit 0
fi

"$SCRIPT_DIR/bump_version.sh" "${NEXT_MINOR}-dev"

FLAGS_FILE="$ROOT_DIR/pkg/harvester/config/feature-flags.js" \
KEY="v${NEXT_MINOR}" \
node - <<'NODE_END'
const fs = require('fs');

const file = process.env.FLAGS_FILE;
const key = process.env.KEY;
const raw = fs.readFileSync(file, 'utf8');

if (raw.includes(`'${ key }':`)) {
  console.log(`${ key } is already in ${ file }`);
  process.exit(0);
}

const updated = raw.replace(/(const FEATURE_FLAGS = \{[\s\S]*?\n)\};/, `$1  '${ key }': [],\n};`);

if (updated === raw) {
  console.error(`FEATURE_FLAGS block not found in ${ file }`);
  process.exit(1);
}

fs.writeFileSync(file, updated);
console.log(`Added ${ key } to ${ file }`);
NODE_END
