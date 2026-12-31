import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const ContentContext = createContext(null);

function isSafeUrl(url) {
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

export function createHttpContentClient({ basePath = '/api/cms', headers = {} } = {}) {
  const prefix = basePath.replace(/\/+$/, '');

  async function request(path, options = {}) {
    const res = await fetch(`${prefix}${path}`, {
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

export function ContentProvider({
  client,
  initialItems = {},
  editMode = false,
  onConflict,
  children
}) {
  const [items, setItems] = useState(initialItems);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    try {
      const next = await client.list();
      setItems(next);
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (client) {
      refresh().catch(() => {});
    }
  }, [client, refresh]);

  const saveKey = useCallback(
    async ({ key, type = 'text', value, expectedVersion, note = '' }) => {
      if (!client) {
        throw new Error('ContentProvider requires a client to save changes.');
      }
      try {
        const record = await client.save({ key, type, value, expectedVersion, note });
        setItems((prev) => ({ ...prev, [key]: record }));
        return { ok: true, record };
      } catch (err) {
        if (err && err.code === 'VERSION_CONFLICT') {
          if (err.current) {
            setItems((prev) => ({ ...prev, [key]: err.current }));
          }
          if (typeof onConflict === 'function') {
            onConflict(err);
          }
          return { ok: false, conflict: err };
        }
        throw err;
      }
    },
    [client, onConflict]
  );

  const rollbackKey = useCallback(
    async ({ key, targetVersion, expectedVersion, note }) => {
      const record = await client.rollback({ key, targetVersion, expectedVersion, note });
      setItems((prev) => ({ ...prev, [key]: record }));
      return record;
    },
    [client]
  );

  const value = { items, loading, editMode, refresh, saveKey, rollbackKey, client };
  return <ContentContext.Provider value={value}>{children}</ContentContext.Provider>;
}

export function useContent(key, fallback = '') {
  const ctx = useContext(ContentContext);
  if (!ctx) {
    return {
      value: fallback,
      version: 0,
      editMode: false,
      record: null,
      save: async () => {
        throw new Error('useContent must be used inside <ContentProvider>.');
      }
    };
  }
  const record = ctx.items[key] || null;
  const version = record ? record.version : 0;
  const value = record ? record.value : fallback;

  const save = useCallback(
    (nextValue, options = {}) =>
      ctx.saveKey({
        key,
        type: options.type || (record ? record.type : 'text'),
        value: nextValue,
        expectedVersion: options.expectedVersion ?? version,
        note: options.note || ''
      }),
    [ctx, key, record, version]
  );

  return { value, version, record, editMode: ctx.editMode, save };
}

export function EditableText({
  contentKey,
  fallback = '',
  as: Tag = 'p',
  className = '',
  multiline = false
}) {
  const { value, version, editMode, save } = useContent(contentKey, fallback);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [draftVersion, setDraftVersion] = useState(version);
  const [conflict, setConflict] = useState(null);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!editing) {
      setDraft(value);
      setDraftVersion(version);
    }
  }, [value, version, editing]);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
    }
  }, [editing]);

  if (!editMode) {
    return <Tag className={className}>{value}</Tag>;
  }

  async function commit() {
    setError(null);
    setConflict(null);
    if (draft === value && draftVersion === version) {
      setEditing(false);
      return;
    }
    try {
      const result = await save(draft, { type: 'text', expectedVersion: draftVersion });
      if (result.ok) {
        setEditing(false);
      } else if (result.conflict) {
        setConflict(result.conflict);
      }
    } catch (err) {
      setError(err.message || 'Save failed.');
    }
  }

  if (!editing) {
    return (
      <Tag
        className={className}
        data-cms-key={contentKey}
        data-cms-version={version}
        title={`Click to edit (${contentKey} v${version})`}
        onClick={() => {
          setDraft(value);
          setDraftVersion(version);
          setConflict(null);
          setError(null);
          setEditing(true);
        }}
        style={{ outline: '1px dashed rgba(37, 99, 235, 0.5)', outlineOffset: 3, cursor: 'text' }}
      >
        {value}
      </Tag>
    );
  }

  const InputTag = multiline ? 'textarea' : 'input';
  return (
    <span style={{ display: 'inline-block', width: '100%' }}>
      <InputTag
        ref={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setEditing(false);
            setConflict(null);
          } else if (e.key === 'Enter' && !multiline) {
            e.preventDefault();
            commit();
          }
        }}
        className={className}
        style={{ width: '100%', boxSizing: 'border-box' }}
      />
      <span style={{ display: 'flex', gap: 6, marginTop: 4, fontSize: 12 }}>
        <button type="button" onClick={commit}>Save</button>
        <button type="button" onClick={() => setEditing(false)}>Cancel</button>
        <span style={{ opacity: 0.65 }}>{contentKey} (base v{draftVersion})</span>
      </span>
      {conflict && (
        <span style={{ display: 'block', marginTop: 6, fontSize: 12, color: '#991b1b' }}>
          Conflict: latest is v{conflict.actualVersion} ("{String(conflict.current?.value ?? '')}").{' '}
          <button
            type="button"
            onClick={() => {
              setDraftVersion(conflict.actualVersion);
              setConflict(null);
            }}
          >
            Rebase my draft on v{conflict.actualVersion}
          </button>{' '}
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setConflict(null);
            }}
          >
            Keep latest
          </button>
        </span>
      )}
      {error && <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: '#991b1b' }}>{error}</span>}
    </span>
  );
}

export function EditableLink({ contentKey, fallback = { label: 'Learn more', href: '/' }, className = '' }) {
  const { value, version, editMode, save } = useContent(contentKey, fallback);
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(value.label);
  const [href, setHref] = useState(value.href);
  const [error, setError] = useState(null);

  const safeHref = isSafeUrl(value.href) ? value.href : '#';

  if (!editMode) {
    return (
      <a className={className} href={safeHref}>
        {value.label}
      </a>
    );
  }

  async function commit() {
    setError(null);
    if (!isSafeUrl(href)) {
      setError('Only http:, https:, /, or # URLs are allowed.');
      return;
    }
    const result = await save({ label, href }, { type: 'link', expectedVersion: version });
    if (result.ok) setEditing(false);
    else if (result.conflict) setError(`Conflict: reload latest v${result.conflict.actualVersion} and retry.`);
  }

  if (!editing) {
    return (
      <a
        className={className}
        href={safeHref}
        data-cms-key={contentKey}
        onClick={(e) => {
          e.preventDefault();
          setLabel(value.label);
          setHref(value.href);
          setError(null);
          setEditing(true);
        }}
        style={{ outline: '1px dashed rgba(37, 99, 235, 0.5)', outlineOffset: 3 }}
      >
        {value.label}
      </a>
    );
  }

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
      <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" />
      <input value={href} onChange={(e) => setHref(e.target.value)} placeholder="https://..." />
      <span style={{ display: 'flex', gap: 6, fontSize: 12 }}>
        <button type="button" onClick={commit}>Save</button>
        <button type="button" onClick={() => setEditing(false)}>Cancel</button>
      </span>
      {error && <span style={{ fontSize: 12, color: '#991b1b' }}>{error}</span>}
    </span>
  );
}

export function EditableImage({
  contentKey,
  fallback = { src: '', alt: '' },
  className = '',
  onUpload
}) {
  const { value, version, editMode, save } = useContent(contentKey, fallback);
  const [editing, setEditing] = useState(false);
  const [src, setSrc] = useState(value.src);
  const [alt, setAlt] = useState(value.alt);
  const [error, setError] = useState(null);

  const safeSrc = isSafeUrl(value.src) ? value.src : '';

  if (!editMode) {
    return safeSrc ? <img className={className} src={safeSrc} alt={value.alt} /> : null;
  }

  async function commit() {
    setError(null);
    if (!isSafeUrl(src)) {
      setError('Only http:, https:, or / URLs are allowed.');
      return;
    }
    const result = await save({ src, alt }, { type: 'image', expectedVersion: version });
    if (result.ok) setEditing(false);
    else if (result.conflict) setError(`Conflict: reload latest v${result.conflict.actualVersion} and retry.`);
  }

  async function handleFile(e) {
    const file = e.target.files?.[0];
    if (!file || typeof onUpload !== 'function') return;
    try {
      const uploadedUrl = await onUpload(file);
      setSrc(uploadedUrl);
    } catch (err) {
      setError(err.message || 'Upload failed.');
    }
  }

  return (
    <span style={{ display: 'inline-block', position: 'relative' }}>
      {safeSrc && <img className={className} src={safeSrc} alt={value.alt} />}
      {!editing ? (
        <button
          type="button"
          onClick={() => {
            setSrc(value.src);
            setAlt(value.alt);
            setError(null);
            setEditing(true);
          }}
        >
          Edit image
        </button>
      ) : (
        <span style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
          {typeof onUpload === 'function' && <input type="file" accept="image/*" onChange={handleFile} />}
          <input value={src} onChange={(e) => setSrc(e.target.value)} placeholder="Image URL" />
          <input value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="Alt text" />
          <span style={{ display: 'flex', gap: 6, fontSize: 12 }}>
            <button type="button" onClick={commit}>Save</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </span>
          {error && <span style={{ fontSize: 12, color: '#991b1b' }}>{error}</span>}
        </span>
      )}
    </span>
  );
}

export function VersionHistoryPanel({ contentKey }) {
  const ctx = useContext(ContentContext);
  const [versions, setVersions] = useState([]);
  const [diff, setDiff] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!ctx?.client) return;
    const list = await ctx.client.listVersions(contentKey);
    setVersions(list);
  }, [ctx, contentKey]);

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  if (!ctx?.client) return null;
  const latest = versions[0];

  return (
    <div data-cms-history={contentKey}>
      <h4>History for {contentKey}</h4>
      {error && <p style={{ color: '#991b1b' }}>{error}</p>}
      <ul>
        {versions.map((entry) => (
          <li key={entry.version}>
            <strong>v{entry.version}</strong> by {entry.author} ({entry.updatedAt}){' '}
            {entry.note ? `[${entry.note}] ` : ''}
            {latest && entry.version !== latest.version && (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    setDiff(await ctx.client.diff(contentKey, entry.version, latest.version));
                  }}
                >
                  Diff vs latest
                </button>{' '}
                <button
                  type="button"
                  onClick={async () => {
                    await ctx.rollbackKey({
                      key: contentKey,
                      targetVersion: entry.version,
                      expectedVersion: latest.version
                    });
                    await load();
                  }}
                >
                  Rollback
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {diff && (
        <pre>
          {diff.hunks
            .map((h) => `${h.type === 'add' ? '+' : h.type === 'remove' ? '-' : ' '} ${h.line}`)
            .join('\n')}
        </pre>
      )}
    </div>
  );
}

export function ContentCritiquePanel({ contentKey, draftValue, type, onApplySuggestion }) {
  const ctx = useContext(ContentContext);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const runCritique = useCallback(async () => {
    if (!ctx?.client?.critique) return;
    setLoading(true);
    setError(null);
    try {
      const body = draftValue !== undefined ? { value: draftValue, type } : {};
      setReport(await ctx.client.critique(contentKey, body));
    } catch (err) {
      setError(err.message || 'Critique failed.');
    } finally {
      setLoading(false);
    }
  }, [ctx, contentKey, draftValue, type]);

  if (!ctx?.client) return null;

  return (
    <div data-cms-critique={contentKey} style={{ border: '1px solid #e5e5e5', padding: 12, marginTop: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong>Editorial Critique: {contentKey}</strong>
        <button type="button" onClick={runCritique} disabled={loading}>
          {loading ? 'Checking…' : 'Critique copy'}
        </button>
      </div>
      {error && <p style={{ color: '#991b1b', fontSize: 13 }}>{error}</p>}
      {report && (
        <div style={{ marginTop: 10, fontSize: 13 }}>
          <p style={{ margin: '0 0 8px' }}>
            <strong>
              Grade {report.grade} ({report.score.overall}/100)
            </strong>{' '}
            — Humanness {report.score.humanness} · Clarity {report.score.clarity} · Impact {report.score.impact}
          </p>
          <p style={{ margin: '0 0 8px', color: '#525252' }}>{report.summary}</p>
          {report.findings.length > 0 && (
            <ul style={{ margin: '0 0 8px', paddingLeft: 18 }}>
              {report.findings.map((f, idx) => (
                <li key={`${f.id}-${idx}`}>
                  <strong>[{f.severity}]</strong> {f.message}
                  {f.suggestion ? ` — ${f.suggestion}` : ''}
                </li>
              ))}
            </ul>
          )}
          {report.proposal && (
            <div style={{ background: '#f5f5f4', padding: 10, border: '1px solid #d4d4d4' }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Suggested rewrite (base v{report.proposal.expectedVersion}):</div>
              <div style={{ marginBottom: 6 }}>
                {typeof report.proposal.suggestedValue === 'string'
                  ? report.proposal.suggestedValue
                  : JSON.stringify(report.proposal.suggestedValue)}
              </div>
              {report.proposal.rationale && (
                <div style={{ color: '#525252', marginBottom: 8 }}>{report.proposal.rationale}</div>
              )}
              {typeof onApplySuggestion === 'function' && (
                <button
                  type="button"
                  onClick={() => onApplySuggestion(report.proposal.suggestedValue, report.proposal.expectedVersion)}
                >
                  Apply suggestion to draft
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AnalyticsHotspotsPanel({ days = 14, onSelectKey }) {
  const ctx = useContext(ContentContext);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!ctx?.client?.getHotspots) return;
    setLoading(true);
    setError(null);
    try {
      setReport(await ctx.client.getHotspots({ days }));
    } catch (err) {
      setError(err.message || 'Failed to load analytics hotspots.');
    } finally {
      setLoading(false);
    }
  }, [ctx, days]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  if (!ctx?.client) return null;

  return (
    <div data-cms-hotspots style={{ border: '1px solid #e5e5e5', padding: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong>Editorial Analytics Hotspots ({days}d)</strong>
        <button type="button" onClick={load} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {error && <p style={{ color: '#991b1b', fontSize: 13 }}>{error}</p>}
      {report && (
        <div style={{ marginTop: 10, fontSize: 13 }}>
          <p style={{ margin: '0 0 10px', color: '#525252' }}>{report.summary}</p>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {report.hotspots.map((spot) => (
              <li
                key={spot.path}
                style={{ borderTop: '1px solid #e5e5e5', padding: '10px 0', display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span>
                    <strong>{spot.path}</strong> · <code>{spot.quadrant}</code>
                  </span>
                  <span>
                    {spot.views} views · {Math.round(spot.bounceRate * 100)}% bounce
                  </span>
                </div>
                <div style={{ color: '#525252' }}>{spot.recommendedAction}</div>
                {spot.contentKeys.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                    {spot.contentKeys.map((entry) => (
                      <button
                        key={entry.key}
                        type="button"
                        onClick={() => onSelectKey && onSelectKey(entry.key, spot)}
                      >
                        Edit {entry.key}
                        {entry.version ? ` (v${entry.version})` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
