# Node 24, pinned by digest. To move it: docker buildx imagetools inspect node:24-alpine
FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
# prlimit, which holds ffmpeg to its memory, is in util-linux-misc.
RUN apk add --no-cache ffmpeg util-linux-misc
# yt-dlp is not in the image unless you ask for it: --build-arg YTDLP=latest, or a version. README.md says what to
# know before you do.
ARG YTDLP=
RUN if [ -n "$YTDLP" ]; then \
      apk add --no-cache python3 && python3 -m venv /opt/yt-dlp && \
      /opt/yt-dlp/bin/pip install --no-cache-dir --disable-pip-version-check "yt-dlp[default]$([ "$YTDLP" = latest ] || echo "==$YTDLP")" && \
      ln -s /opt/yt-dlp/bin/yt-dlp /usr/local/bin/yt-dlp; \
    fi
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json stellarr.bot.json ./
COPY src ./src
# Only /data is ever written, and /tmp by yt-dlp. A new named volume takes its owner from here; a folder of the host
# keeps its own, so there either give the folder to 1000:1000 or start the container with --user.
RUN mkdir -p /data /config && chown node:node /data
# 1000:1000, the user that every node image has.
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 CMD ["node", "src/healthcheck.js"]
CMD ["node", "src/main.js"]
