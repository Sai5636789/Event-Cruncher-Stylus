# syntax=docker/dockerfile:1
#
# Production image for Grammar Cruncher's student app with the ECS Recording Space (ecs-gc), served under /grammar/
# on the same address as ECS. Build context: the ECS repo root, AFTER the overlay is applied:
#
#   git submodule update --init apps/grammar-cruncher
#   gc-overlay/apply.sh
#   docker build -f gc-overlay/gc.Dockerfile -t ecs-gc .
#
# Only the student app is built. The Grammar Cruncher admin app and the demo's mock backend are NOT included: the
# demo has no sign-in, and content comes from the real Grammar Cruncher API (GC_API_URL, set when the container starts;
# see nginx/30-gc-config.sh).

FROM node:20-bookworm-slim AS build

# Built for /grammar/ and the production branch of apiParser(), which needs no API key.
ENV PUBLIC_URL=/grammar \
    REACT_APP_DEV_HARDSET=false \
    REACT_APP_BASE_API_PROD=/grammar/api \
    REACT_APP_RULE_ENGINE_URL=/grammar/rules \
    GENERATE_SOURCEMAP=false \
    CI=false \
    NODE_OPTIONS="--openssl-legacy-provider --max-old-space-size=1400"

WORKDIR /src
COPY apps/grammar-cruncher/package.json apps/grammar-cruncher/package-lock.json ./
COPY apps/grammar-cruncher/apps/admin/package.json apps/admin/
COPY apps/grammar-cruncher/apps/student/package.json apps/student/
COPY apps/grammar-cruncher/packages packages
RUN npm ci -w gc-student --no-audit --no-fund

COPY apps/grammar-cruncher/apps/student apps/student
# The overlay must already be in place (gc-overlay/apply.sh): refuse to build Grammar Cruncher without the Recording Space.
RUN test -d apps/student/src/tdp/recording-space || { echo "Run gc-overlay/apply.sh before building this image." >&2; exit 1; }
# .env.example holds the non-secret build values (API version); the ENV above override the rest.
RUN cd apps/student && cp .env.example .env && npx --no-install react-scripts build

FROM nginx:stable AS runtime
ENV GC_API_URL=https://grammarcruncher.languages.ufl.edu/api \
    GC_RULES_URL= \
    DNS_RESOLVER=127.0.0.11
RUN rm -f /etc/nginx/conf.d/default.conf
COPY --from=build /src/apps/student/build /usr/share/nginx/html/grammar
COPY gc-overlay/nginx/30-gc-config.sh /docker-entrypoint.d/30-gc-config.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/30-gc-config.sh && chmod +x /docker-entrypoint.d/30-gc-config.sh
EXPOSE 8080
