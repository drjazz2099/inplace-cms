export function isSafeUrl(url) {
  if (typeof url !== 'string' || url.trim() === '') return false;
  const trimmed = url.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  if (trimmed.startsWith('#')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function createHttpContentClient({ basePath = '/api/cms', headers = {}, fetchImpl = globalThis.fetch } = {}) {
  const prefix = basePath.replace(/\/+$/, '');

  async function request(path, options = {}) {
    const res = await fetchImpl(`${prefix}${path}`, {
      ...options,
      headers: {
        'content-type': 'application/json',
        ...headers,
        ...(options.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `CMS request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      err.current = data.current;
      err.expectedVersion = data.expectedVersion;
      err.actualVersion = data.actualVersion;
      throw err;
    }
    return data;
  }

  return {
    async list() {
      const data = await request('/content');
      return data.items || {};
    },
    async get(key) {
      return request(`/content/${encodeURIComponent(key)}`);
    },
    async save({ key, type = 'text', value, expectedVersion, note = '' }) {
      return request(`/content/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ type, value, expectedVersion, note })
      });
    },
    async listVersions(key) {
      const data = await request(`/content/${encodeURIComponent(key)}/versions`);
      return data.versions || [];
    },
    async diff(key, from, to) {
      return request(`/content/${encodeURIComponent(key)}/diff?from=${from}&to=${to}`);
    },
    async rollback({ key, targetVersion, expectedVersion, note }) {
      return request(`/content/${encodeURIComponent(key)}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ targetVersion, expectedVersion, note })
      });
    },
    async critique(key, draft = {}) {
      return request(`/content/${encodeURIComponent(key)}/critique`, {
        method: 'POST',
        body: JSON.stringify(draft)
      });
    },
    async getHotspots({ days = 14, limit = 20 } = {}) {
      return request(`/analytics/hotspots?days=${encodeURIComponent(days)}&limit=${encodeURIComponent(limit)}`);
    },
    async getVersionImpact(key, { path, windowDays = 7, targetVersion } = {}) {
      const qs = new URLSearchParams({ windowDays: String(windowDays) });
      if (path) qs.set('path', path);
      if (targetVersion) qs.set('targetVersion', String(targetVersion));
      return request(`/analytics/impact/${encodeURIComponent(key)}?${qs.toString()}`);
    }
  };
}
