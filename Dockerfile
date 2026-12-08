# Imagen de la API de ShipNow.
#   docker build -t shipnow-api .
#   docker run --rm -p 8080:8080 --env-file .env shipnow-api
# La configuración (MONGODB_URI, JWT_SECRET...) llega al contenedor desde fuera, con --env-file
# o -e: la imagen no contiene ningún archivo .env.

# ---------- Etapa 1: dependencias ----------
# Se instalan aparte para que la imagen final no cargue con pnpm ni con su caché de descargas
FROM node:22-alpine AS dependencies

WORKDIR /app

# pnpm, en la versión que fija el campo "packageManager" de package.json
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

# Primero solo los archivos que definen las dependencias: mientras no cambien, Docker reutiliza
# esta capa y no reinstala en cada construcción
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Versiones exactas del lockfile y sin dependencias de desarrollo (Mocha, Supertest, c8...)
RUN pnpm install --frozen-lockfile --prod

# ---------- Etapa 2: imagen final ----------
FROM node:22-alpine

# Valores por defecto de la imagen; --env-file y -e los reemplazan
ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app

COPY --from=dependencies /app/node_modules ./node_modules

# El código de la aplicación. Lo que no debe entrar (.env, .git, logs, uploads, tests...) está
# en .dockerignore
COPY . .

# Carpetas donde la aplicación escribe, a nombre del usuario sin privilegios que la ejecuta.
# El resto de /app pertenece a root: la aplicación no puede modificar su propio código
RUN mkdir -p logs uploads && chown node:node logs uploads
USER node

# Puerto en que escucha la API dentro del contenedor (variable PORT)
EXPOSE 8080

# Docker consulta el health check de la API: responde 200 solo si hay conexión con MongoDB
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health" || exit 1

# Mismo comando que `npm start`, sin npm de por medio: así `docker stop` entrega SIGTERM
# directamente a la aplicación, que termina las peticiones en curso antes de salir
CMD ["node", "src/server.js"]
