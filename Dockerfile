# Start this image after PostgreSQL is accepting connections. See docs/V2_STATUS.md.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS run
WORKDIR /app
ENV NODE_ENV=production
# OCR for scanned syllabi
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng && rm -rf /var/lib/apt/lists/*
COPY --from=build /app ./
EXPOSE 3000
# Run migrations, then the web server. Run `npm run worker` as a second process/service.
CMD ["sh", "-c", "export APP_URL=\"${APP_URL:-$RENDER_EXTERNAL_URL}\"; npm run db:migrate && exec npm start"]
