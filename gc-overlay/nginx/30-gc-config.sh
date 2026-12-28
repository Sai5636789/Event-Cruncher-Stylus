#!/bin/sh
# Runs when the Grammar Cruncher (ecs-gc) container starts: the nginx image executes every script in
# /docker-entrypoint.d/ before launching nginx. Writes the site config from the container's environment:
#
#   GC_API_URL     Grammar Cruncher's content API, for example https://grammarcruncher.languages.ufl.edu/api
#                  Browser calls to /grammar/api/... are forwarded to it.
#   GC_RULES_URL   Optional Rule Engine (word info, paradigms, translation), for example http://gc-rules:8000
#                  Empty: /grammar/rules/ answers 503 and those features are unavailable.
#   DNS_RESOLVER   Resolver for the upstream names, looked up at request time.   (127.0.0.11, Docker's)
#
# Nothing the browser sent is forwarded upstream except the body and its content type: no cookies, no
# Authorization, and none of the Shibboleth proxy's headers (its secret key and the student's identity).
set -eu

conf=/etc/nginx/conf.d/default.conf
resolver="${DNS_RESOLVER:-127.0.0.11}"
valid='^https?://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$'

# origin and path of a URL, with no trailing slash on the path
origin_of() { printf '%s' "$1" | sed -E 's#^(https?://[^/]+).*#\1#'; }
path_of() { p="${1#"$(origin_of "$1")"}"; printf '%s' "${p%/}"; }
host_of() { printf '%s' "$1" | sed -E 's#^https?://([^/:]+).*#\1#'; }

# A forwarded location for one upstream (or a 503 when it is not configured).
upstream_block() {
    prefix="$1" url="$2" name="$3"
    if [ -z "$url" ]; then
        printf '    location %s { default_type application/json; return 503 %s; }\n' "$prefix" "'{\"error\":\"$name is not configured.\"}'"
        return
    fi
    if ! printf '%s' "$url" | grep -Eq "$valid"; then echo "gc-config: $name URL is not a plain http(s) address: $url" >&2; exit 1; fi
    cat <<EOF
    location $prefix {
        resolver $resolver valid=30s;
        set \$upstream_origin "$(origin_of "$url")";
        rewrite ^${prefix}(.*)\$ $(path_of "$url")/\$1 break;
        proxy_pass \$upstream_origin;
        proxy_http_version 1.1;
        proxy_ssl_server_name on;
        proxy_pass_request_headers off;
        proxy_set_header Host "$(host_of "$url")";
        proxy_set_header Accept \$http_accept;
        proxy_set_header Content-Type \$content_type;
        proxy_set_header Content-Length \$content_length;
        proxy_hide_header Set-Cookie;
        proxy_read_timeout 60s;
    }
EOF
}

{
cat <<EOF
server {
    listen 8080;
    server_name _;
    root /usr/share/nginx/html;
    client_max_body_size 2m;
    absolute_redirect off;

    gzip on;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;

EOF
upstream_block /grammar/api/ "${GC_API_URL:-}" "The Grammar Cruncher API"
upstream_block /grammar/rules/ "${GC_RULES_URL:-}" "The Grammar Cruncher Rule Engine"
cat <<'EOF'

    # Content-hashed build output can be cached indefinitely.
    location /grammar/static/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
        try_files $uri =404;
    }

    # The student app uses BrowserRouter under /grammar/: unknown paths fall back to its index.html.
    location /grammar/ {
        add_header Cache-Control "no-cache";
        try_files $uri $uri/ /grammar/index.html;
    }

    location = /grammar { return 301 /grammar/; }
    location / { return 404; }
}
EOF
} > "$conf"

echo "gc-config: wrote $conf (GC_API_URL='${GC_API_URL:-}', GC_RULES_URL='${GC_RULES_URL:-}')"
