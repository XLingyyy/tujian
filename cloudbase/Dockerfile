# CloudBase 云托管镜像。由 `npm run pack:cloudbase` 复制到 deploy/cloudbase/，与本地构建好的 dist/ 放在一起上传。
# 服务端已被 esbuild 打包成单文件（含 hono），运行时不需要 node_modules，云端也不用 npm install。
# 密钥不在镜像里：ZHIHU_ACCESS_SECRET / LLM_API_KEY 等在云托管控制台的「环境变量」里配置。
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=80
COPY dist ./dist

EXPOSE 80
CMD ["node", "dist/server.mjs"]
