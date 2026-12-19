FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 REVIEW_DB=/data/review.db REPORTS_DIR=/data/reports MAIL_OUTBOX=/data/outbox HR_CSV=/hr/employees.csv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY policy ./policy
RUN mkdir /data && chown node /data
USER node
EXPOSE 3007
CMD ["node", "--disable-warning=ExperimentalWarning", "src/web/server.js"]
