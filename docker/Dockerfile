FROM node:24-bookworm-slim AS node

FROM ubuntu:24.04

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules

RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      bubblewrap ca-certificates curl git gh gnupg jq less procps python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*

# Package install scripts are blocked. Only @future-agi packages, never @omega.
RUN npm install -g --ignore-scripts @future-agi/omega@1.8.1

RUN useradd --create-home --shell /bin/bash dev \
 && mkdir -p /work /home/dev/.tirion /home/dev/tirion-bin \
 && chown -R dev:dev /work /home/dev
USER dev

ENV TIRION_INSTALL_DIR=/home/dev/tirion-bin \
    PATH=/home/dev/tirion-bin:/usr/local/bin:/usr/bin:/bin \
    NPM_CONFIG_IGNORE_SCRIPTS=true \
    DO_NOT_TRACK=1

RUN curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh -o /tmp/tirion-install.sh \
 && sh /tmp/tirion-install.sh --no-app \
 && rm /tmp/tirion-install.sh

WORKDIR /work
CMD ["sleep", "infinity"]
