FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY tsconfig.json ./
COPY src/shared ./src/shared
COPY src/server ./src/server
COPY ml_service/artifacts ./ml_service/artifacts

ENV NODE_ENV=production
ENV SIMULATOR_PORT=3001
ENV DISABLE_AUTO_FASTAPI=1

EXPOSE 3001

CMD ["./node_modules/.bin/tsx", "src/server/simulatorWorker.ts"]
