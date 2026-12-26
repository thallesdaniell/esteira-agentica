# syntax=docker/dockerfile:1.7
# Estágio 1: instala só dependências de produção (hoje não há nenhuma; o
# estágio garante que devDependencies nunca cheguem à imagem final).
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Estágio 2: runtime alpine mínimo. Só o binário do node (sem npm/yarn,
# que trazem dezenas de pacotes e CVEs), pacotes do SO atualizados, sem
# shell (busybox removido: menos superfície e menos CVEs) e usuário não root.
FROM alpine:3.23
RUN apk upgrade --no-cache \
 && apk add --no-cache libstdc++ libgcc \
 && addgroup -S -g 10001 app \
 && adduser -S -D -H -u 10001 -G app app \
 && apk del --no-cache --force-broken-world busybox busybox-binsh ssl_client alpine-baselayout
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
# correção 10 (revalidação 9, 70c85c6): bloco ENV e ARG na lista branca do G7
# (policy/dockerfile/dockerfile.rego + policy/data/image.json): NODE_ENV fixo em
# production; GIT_SHA só do build-arg, sem default (build sem --build-arg GIT_SHA
# gera imagem que a checagem do release reprova e o app não sobe)
ARG GIT_SHA
ENV NODE_ENV=production \
    PORT=8080 \
    GIT_SHA=${GIT_SHA}
WORKDIR /app
COPY --from=deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --chown=10001:10001 package.json ./
COPY --chown=10001:10001 src ./src
# correção 8: o contrato de sucesso por rota (mesma fonte do medidor externo);
# o app conta como erro a resposta que ele mesmo dá fora do contrato
COPY --chown=10001:10001 loadgen/contract.js loadgen/contract.json ./loadgen/
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/node"]
CMD ["-e", "require('node:http').createServer(require('./src/app').createApp({}).handler).listen(8080)"]
