#!/usr/bin/env sh
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
LUMEN3D_HOME="$DIR/Lumen3D"
export LUMEN3D_HOME
exec node "$DIR/lumen3d-skill/scripts/lumen3d.mjs" "$@"
