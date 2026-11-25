const defaultApi = 'https://tujian-349660-7-1534928479.sh.run.tcloudbase.com'

export function apiOrigin(raw = defaultApi) {
  const url = URL.canParse(raw) ? new URL(raw) : null
  // Comparing href also rejects empty query/hash delimiters, which URL.search/hash omit.
  if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      url.pathname !== '/' || url.href !== url.origin + '/') {
    throw new Error('API 地址必须是 HTTPS 源地址，只能包含域名和可选端口')
  }
  return url.origin
}
