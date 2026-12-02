export async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  if (json !== undefined) {
    headers = { ...headers, 'Content-Type': 'application/json' };
    body = JSON.stringify(json);
  }
  const response = await fetch('/api/' + path, { method, headers, body });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
  return data;
}
export const submit = (file, params) => api('jobs', { method: 'POST', body: file, headers: {
  'Content-Type': 'application/octet-stream', 'X-Waifu-Params': JSON.stringify(params),
  'X-Waifu-Filename': encodeURIComponent(file.name || '剪贴板.png'),
} });
export const fileURL = (id, kind, thumb = false) => `/api/jobs/${id}/files/${kind}${thumb ? '?size=thumb' : ''}`;
