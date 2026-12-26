FROM --platform=$BUILDPLATFORM node:22-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS server
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
COPY --from=web /src/server/web/dist ./web/dist
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /noteapp . && mkdir /data

FROM scratch
COPY --from=server /noteapp /noteapp
COPY --from=server --chown=65532:65532 /data /data
USER 65532:65532
ENV NOTEAPP_DATA=/data
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/noteapp"]
