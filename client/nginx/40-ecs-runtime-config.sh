#!/bin/sh
# Runs when the production client container starts (the nginx image executes
# every script in /docker-entrypoint.d/ before launching nginx).
#
# Writes env-config.js, which the browser loads before the application bundle,
# so settings come from the host running the container rather than from the
# image. An unset or empty API_BASE_URL means "same origin".

set -eu

runtime_config_path="/usr/share/nginx/html/env-config.js"

# Escape backslashes and double quotes so the value is a valid JavaScript string.
escaped_api_base_url="$(printf '%s' "${API_BASE_URL:-}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"

cat > "${runtime_config_path}" <<EOF
window.__ECS_CONFIG__ = {
  API_BASE_URL: "${escaped_api_base_url}"
};
EOF

echo "ecs-runtime-config: wrote ${runtime_config_path} (API_BASE_URL='${API_BASE_URL:-}')"

# ---- Hostnames ------------------------------------------------------------
# Every hostname the proxy sends here serves the whole platform (landing page, ECS, /grammar/ and /api/).
#   ECS_HOST_ROOTS   What the root page opens on each hostname, comma-separated host=path, for example
#                    "grammar-cruncher.rc.ufl.edu=/grammar/,ecs.rc.ufl.edu=/start". Other hostnames go by port:
#                    CLIENT_PORT (3000) opens ECS, GC_PORT (3001) Grammar Cruncher, LANDING_PORT (3003) the landing page.
#   ECS_HOME_ORIGIN  Optional home address, for example https://language-tools.rc.ufl.edu. When set, pages
#                    opened on any other hostname move to the same path there, so all student work happens
#                    under one login and one account even if each hostname's login names people differently.
#                    /api/ is not redirected. Empty: every hostname is fully usable.
hosts_conf=/etc/nginx/conf.d/00-ecs-hosts.conf
host_re='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$'
path_re='^/[A-Za-z0-9/._-]*$'
roots="$(printf '%s' "${ECS_HOST_ROOTS:-}" | tr 'A-Z' 'a-z' | tr -d ' ')"
home="$(printf '%s' "${ECS_HOME_ORIGIN:-}" | tr -d ' ' | sed 's#/*$##')"
ecs_port="${CLIENT_PORT:-3000}"; gc_port="${GC_PORT:-3001}"; landing_port="${LANDING_PORT:-3003}"
for p in "$ecs_port" "$gc_port" "$landing_port"; do
    if ! printf '%s' "$p" | grep -Eq '^[0-9]{1,5}$'; then echo "ecs-runtime-config: port is not a number: $p" >&2; exit 1; fi
done
if [ "$ecs_port" = "$gc_port" ] || [ "$ecs_port" = "$landing_port" ] || [ "$gc_port" = "$landing_port" ]; then
    echo "ecs-runtime-config: CLIENT_PORT, GC_PORT and LANDING_PORT must differ" >&2; exit 1
fi
{
    echo "# Written by 40-ecs-runtime-config.sh from ECS_HOST_ROOTS, ECS_HOME_ORIGIN and the three ports."
    echo '# Without a hostname entry, the port decides: ECS, Grammar Cruncher, or the landing page.'
    echo 'map $server_port $ecs_port_root {'
    echo '    default "";'
    echo "    \"$ecs_port\" \"/start\";"
    echo "    \"$gc_port\" \"/grammar/\";"
    echo '}'
    echo 'map $host $ecs_root_path {'
    echo '    default $ecs_port_root;'
    old_ifs="$IFS"; IFS=','
    for pair in $roots; do
        [ -n "$pair" ] || continue
        host="${pair%%=*}"; target="${pair#*=}"
        if ! printf '%s' "$host" | grep -Eq "$host_re" || ! printf '%s' "$target" | grep -Eq "$path_re" || [ "$host" = "$pair" ]; then
            echo "ecs-runtime-config: ECS_HOST_ROOTS entry is not host=/path: $pair" >&2; exit 1
        fi
        echo "    \"$host\" \"$target\";"
    done
    IFS="$old_ifs"
    echo '}'
    if [ -n "$home" ]; then
        if ! printf '%s' "$home" | grep -Eq '^https?://[a-z0-9.-]+(:[0-9]+)?$'; then
            echo "ecs-runtime-config: ECS_HOME_ORIGIN must be an address like https://language-tools.rc.ufl.edu: $home" >&2; exit 1
        fi
        home_host="$(printf '%s' "$home" | sed -E 's#^https?://([^/:]+).*#\1#')"
        echo 'map $host $ecs_off_home {'
        echo '    default 1;'
        echo "    \"$home_host\" 0;"
        echo '}'
    else
        echo 'map $host $ecs_off_home { default 0; }'
    fi
    echo "map \$host \$ecs_home_origin { default \"$home\"; }"
} > "$hosts_conf"
echo "ecs-runtime-config: wrote ${hosts_conf} (ECS_HOST_ROOTS='${roots}', ECS_HOME_ORIGIN='${home}')"
