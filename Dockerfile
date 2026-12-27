FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY . .
ARG ENTRY
ENV ENTRY=${ENTRY}
CMD ["sh", "-c", "node --no-warnings $ENTRY"]
