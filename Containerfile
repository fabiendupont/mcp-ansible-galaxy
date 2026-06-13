FROM docker.io/oven/bun:1 AS build
WORKDIR /build
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile 2>/dev/null || bun install
COPY tsconfig.json ./
COPY src/ src/
RUN bun build src/index.ts --compile --outfile ansible-galaxy-mcp

FROM registry.access.redhat.com/ubi10/ubi-micro
COPY --from=build /build/ansible-galaxy-mcp /usr/local/bin/ansible-galaxy-mcp
EXPOSE 8080
USER 1001
ENTRYPOINT ["ansible-galaxy-mcp", "--http"]
