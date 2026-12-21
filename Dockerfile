# syntax=docker/dockerfile:1

########################################
# 1) QIDI Studio 스테이지
#    - QIDI 공식 슬라이서(Ubuntu 22.04용 AppImage)를 풀어 CLI와 X-Max 4 공식 설정을 쓴다.
#    - 릴리스: https://github.com/QIDITECH/QIDIStudio/releases
########################################
FROM ubuntu:22.04 AS qidi-studio

ARG QIDI_STUDIO_URL=https://github.com/QIDITECH/QIDIStudio/releases/download/v2.07.02.73/QIDIStudio_v02.07.02.73_Ubuntu22.AppImage
RUN apt-get -o Acquire::ForceIPv4=true update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/qidi.AppImage "${QIDI_STUDIO_URL}" \
    && chmod +x /tmp/qidi.AppImage \
    && cd /opt && /tmp/qidi.AppImage --appimage-extract >/dev/null \
    && mv squashfs-root qidi-studio \
    && chmod -R a+rX qidi-studio \
    && rm /tmp/qidi.AppImage

########################################
# 2) NestJS 빌드 스테이지
########################################
FROM node:20-bookworm AS node-builder
WORKDIR /app
RUN npm install -g pnpm
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm approve-builds --all
COPY . .
RUN pnpm build
RUN pnpm prune --prod

########################################
# 3) 런타임 스테이지
########################################
# QIDI Studio가 Ubuntu 22.04용(libtiff5, webkit2gtk-4.0 등)이라 런타임도 22.04를 쓰고 node는 공식 이미지에서 가져온다.
FROM ubuntu:22.04 AS production

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get -o Acquire::ForceIPv4=true -o Acquire::http::Pipeline-Depth=0 update && apt-get install -y --no-install-recommends \
        openscad ca-certificates \
        libgtk-3-0 libwebkit2gtk-4.0-37 libgstreamer1.0-0 libgstreamer-plugins-base1.0-0 \
        libgl1 libegl1 libtiff5 libsoup2.4-1 libdbus-1-3 libdrm2 \
        libwayland-client0 libwayland-server0 libfontconfig1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node:20-bookworm-slim /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

COPY --from=node-builder /app/dist ./dist
COPY --from=node-builder /app/node_modules ./node_modules
COPY --from=node-builder /app/package.json ./
COPY --from=qidi-studio /opt/qidi-studio /opt/qidi-studio
# 컬러 출력용 QIDI Studio GUI 프로젝트 설정(템플릿)
COPY src/slicer/profiles ./profiles

RUN mkdir -p ./output \
    && groupadd -r app && useradd -r -m -g app app \
    && chown -R app:app /app

ENV OPENSCAD_BIN=/usr/bin/openscad
ENV QIDI_STUDIO_BIN=/opt/qidi-studio/AppRun
ENV QIDI_PROFILE_DIR="/opt/qidi-studio/resources/profiles/X 4 Series"
ENV QIDI_PROJECT_TEMPLATE=/app/profiles/qidi-x-max4-project.json
ENV OUTPUT_DIR=/app/output
ENV SCAD_GENERATOR=hardcoded

# DB / Redis / JWT / SMTP / 외부 API 값은 .env(docker-compose env_file)로 주입한다.

USER app
EXPOSE 3000
CMD ["node", "dist/main"]
