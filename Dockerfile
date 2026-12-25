FROM node:22-alpine
WORKDIR /workspace
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build
ARG APP=api-gateway
ENV APP=${APP}
CMD ["sh", "-c", "npm run start:$APP"]
