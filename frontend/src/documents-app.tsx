import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';

type DocumentRecord = {
  id: string;
  uploadedById: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  checksum: string;
  version: number;
  status: 'PENDING_PROCESSING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  accessLevel: 'READ' | 'MANAGE';
};

type Permission = {
  id: string;
  principalType: 'USER' | 'ROLE';
  principalId: string;
  permission: 'READ' | 'MANAGE';
  createdAt: string;
};

type DocumentChunkPreview = {
  id: string;
  chunkIndex: number;
  content: string;
  metadata: { section?: string };
};

type Props = {
  session: AuthResponse;
  onAccessToken: (token: string) => void;
};

const ACCEPTED_FORMATS = '.pdf,.docx,.txt,.md,.markdown';

function errorMessage(body: { message?: string | string[] } | null, status: number): string {
  return Array.isArray(body?.message) ? body.message.join(', ') : body?.message || `Request failed (${status})`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DocumentsApp({ session, onAccessToken }: Props) {
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [selected, setSelected] = useState<DocumentRecord | null>(null);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [chunks, setChunks] = useState<DocumentChunkPreview[]>([]);
  const [chunkTotal, setChunkTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [role, setRole] = useState('EMPLOYEE');
  const [permissionLevel, setPermissionLevel] = useState<'READ' | 'MANAGE'>('READ');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [savingPermission, setSavingPermission] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const hasActiveIngestion = documents.some((document) => document.status === 'PENDING_PROCESSING' || document.status === 'PROCESSING');

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await authenticatedFetch(`/api/v1/documents${path}`, session.accessToken, onAccessToken, init);
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: string | string[] } | null;
      throw new Error(errorMessage(body, response.status));
    }
    return response.json() as Promise<T>;
  }

  async function loadDocuments(pageToLoad = page) {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(pageToLoad), limit: '25' });
      if (search.trim()) params.set('search', search.trim());
      const result = await request<{ items: DocumentRecord[]; total: number }>(`?${params.toString()}`);
      setDocuments(result.items);
      setTotal(result.total);
      setSelected((current) => current ? result.items.find((item) => item.id === current.id) ?? null : null);
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load documents.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadDocuments(page); }, [session.user.id, search, page]);

  useEffect(() => {
    if (!hasActiveIngestion) return;
    const timer = window.setInterval(() => void loadDocuments(page), 4_000);
    return () => window.clearInterval(timer);
  }, [hasActiveIngestion, page, search]);

  useEffect(() => {
    if (!selected || selected.accessLevel !== 'MANAGE') {
      setPermissions([]);
      return;
    }
    request<Permission[]>(`/${selected.id}/permissions`)
      .then(setPermissions)
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not load document permissions.'));
  }, [selected?.id, selected?.accessLevel]);

  useEffect(() => {
    let active = true;
    if (!selected || selected.status !== 'COMPLETED') {
      setChunks([]);
      setChunkTotal(0);
      return () => { active = false; };
    }
    request<{ items: DocumentChunkPreview[]; total: number }>(`/${selected.id}/chunks`)
      .then((result) => {
        if (!active) return;
        setChunks(result.items);
        setChunkTotal(result.total);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : 'Could not load extracted chunks.');
      });
    return () => { active = false; };
  }, [selected?.id, selected?.status]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError('Choose a document file to upload.');
      return;
    }
    setUploading(true);
    setError('');
    setNotice('');
    const body = new FormData();
    body.append('file', file);
    if (title.trim()) body.append('title', title.trim());
    try {
      const created = await request<DocumentRecord>('', { method: 'POST', body });
      setTitle('');
      setFile(null);
      setNotice('Document uploaded. Ingestion has been queued.');
      setPage(1);
      await loadDocuments(1);
      setSelected(created);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not upload document.');
    } finally {
      setUploading(false);
    }
  }

  async function replace(fileToUpload: File) {
    if (!selected) return;
    setUploading(true);
    setError('');
    setNotice('');
    const body = new FormData();
    body.append('file', fileToUpload);
    try {
      const updated = await request<DocumentRecord>(`/${selected.id}/replace`, { method: 'POST', body });
      setNotice(`Document replaced with version ${updated.version}.`);
      setSelected(updated);
      await loadDocuments();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not replace document.');
    } finally {
      setUploading(false);
    }
  }

  async function download(document: DocumentRecord) {
    setError('');
    try {
      const response = await authenticatedFetch(
        `/api/v1/documents/${document.id}/download`,
        session.accessToken,
        onAccessToken,
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { message?: string | string[] } | null;
        throw new Error(errorMessage(body, response.status));
      }
      const objectUrl = URL.createObjectURL(await response.blob());
      const anchor = window.document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = document.originalFilename;
      anchor.click();
      URL.revokeObjectURL(objectUrl);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not download document.');
    }
  }

  async function remove(document: DocumentRecord) {
    if (!window.confirm(`Delete “${document.title}”? This cannot be undone.`)) return;
    setError('');
    setNotice('');
    try {
      await request(`/${document.id}`, { method: 'DELETE' });
      if (selected?.id === document.id) setSelected(null);
      setNotice('Document deleted.');
      const pageAfterDelete = total > 1 && total - 1 <= (page - 1) * 25 ? page - 1 : page;
      if (pageAfterDelete !== page) setPage(pageAfterDelete);
      await loadDocuments(pageAfterDelete);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete document.');
    }
  }

  async function grantRolePermission(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSavingPermission(true);
    setError('');
    setNotice('');
    try {
      await request<Permission>(`/${selected.id}/permissions`, {
        method: 'POST',
        body: JSON.stringify({ principalType: 'ROLE', principalId: role, permission: permissionLevel }),
      });
      setPermissions(await request<Permission[]>(`/${selected.id}/permissions`));
      setNotice(`${permissionLevel === 'READ' ? 'Read access' : 'Manage access'} granted to ${role.replace('_', ' ').toLowerCase()}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not grant document access.');
    } finally {
      setSavingPermission(false);
    }
  }

  async function revokePermission(permissionId: string) {
    if (!selected) return;
    setError('');
    try {
      await request(`/${selected.id}/permissions/${permissionId}`, { method: 'DELETE' });
      setPermissions((current) => current.filter((entry) => entry.id !== permissionId));
      setNotice('Document access revoked.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not revoke document access.');
    }
  }

  const canUpload = session.tenant !== null && session.tenant.role !== 'VIEWER';
  const uploadRestriction = !session.tenant
    ? 'Document uploads require an active organization session.'
    : 'Your Viewer role is read-only. Ask an organization administrator to upload documents.';

  return <>
    <div className="heading-row document-heading">
      <div><p className="eyebrow">PRIVATE KNOWLEDGE</p><h1>Documents</h1><p className="subtitle">Upload files, manage access, and track processing status.</p></div>
      <div className="document-heading-actions">
        {canUpload && <button className="button primary" onClick={() => window.document.getElementById('document-upload')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Upload document</button>}
        <button className="button secondary" onClick={() => void loadDocuments()}>Refresh</button>
      </div>
    </div>
    {error && <div className="alert error" role="alert"><span>!</span>{error}</div>}
    {notice && <div className="alert success" role="status"><span>✓</span>{notice}</div>}
    <div className="ingestion-notice" role="status"><span className="ingestion-notice-icon">↻</span><div><strong>Document ingestion</strong><p>Uploads are processed asynchronously. Status updates appear in the library; completed documents include previews of their extracted text chunks.</p></div></div>
    <div className="document-layout">
      <section className="panel document-list-panel">
        <div className="panel-heading"><div><h2>Organization library</h2><p>{total} visible document{total === 1 ? '' : 's'}</p></div><span className="usage-symbol">▤</span></div>
        <div className="document-search"><input aria-label="Search documents" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search title or filename" /></div>
        {loading ? <div className="empty-state"><span className="loader" />Loading documents…</div> : documents.length === 0 ? <div className="empty-state"><span className="empty-icon">▤</span><strong>No documents found</strong><span>Upload a PDF, DOCX, TXT, or Markdown file to get started.</span></div> : <div className="document-list">
          {documents.map((document) => <button
            type="button"
            className={`document-row ${selected?.id === document.id ? 'selected' : ''}`}
            key={document.id}
            onClick={() => setSelected(document)}
          >
            <span className="document-file-icon">{document.originalFilename.split('.').pop()?.toUpperCase().slice(0, 4) ?? 'FILE'}</span>
            <span className="document-row-content"><strong>{document.title}</strong><small>{document.originalFilename} · {formatSize(document.fileSize)}</small></span>
            <span className={`document-status ${document.status.toLowerCase()}`}>{document.status.replaceAll('_', ' ').toLowerCase()}</span>
          </button>)}
        </div>}
        {total > 25 && <div className="document-pagination"><span>{(page - 1) * 25 + 1}–{Math.min(page * 25, total)} of {total}</span><div><button className="button secondary" disabled={loading || page <= 1} onClick={() => setPage((current) => current - 1)}>Previous</button><span>Page {page} of {Math.ceil(total / 25)}</span><button className="button secondary" disabled={loading || page >= Math.ceil(total / 25)} onClick={() => setPage((current) => current + 1)}>Next</button></div></div>}
      </section>

      <div className="document-detail-column">
        <section className="panel detail-panel" id="document-upload">
          <div className="panel-heading"><div><h2>Upload a document</h2><p>PDF, DOCX, TXT, and Markdown · 25 MB maximum</p></div></div>
          {canUpload ? <form className="tenant-form" onSubmit={(event) => void upload(event)}>
            <label>Document title <span className="optional">Optional</span><input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} placeholder="Use the filename if left blank" /></label>
            <label>Choose file<input type="file" accept={ACCEPTED_FORMATS} required onChange={(event) => setFile(event.target.files?.[0] ?? null)} /><small>Files are stored privately and checked by file contents, not just the extension.</small></label>
            <button className="button primary" disabled={uploading || !file}>{uploading ? 'Uploading…' : 'Upload document'}</button>
          </form> : <p className="upload-restriction">{uploadRestriction}</p>}
        </section>

        {selected ? <section className="panel detail-panel">
          <div className="panel-heading"><div><h2>Document details</h2><p>Version {selected.version} · {formatSize(selected.fileSize)}</p></div><span className={`document-status ${selected.status.toLowerCase()}`}>{selected.status.replaceAll('_', ' ').toLowerCase()}</span></div>
          <div className="detail-body document-metadata">
            <div className="document-title-line"><span className="document-file-icon large">{selected.originalFilename.split('.').pop()?.toUpperCase().slice(0, 4) ?? 'FILE'}</span><div><h3>{selected.title}</h3><span>{selected.originalFilename}</span></div></div>
            <dl className="meta-list"><div><dt>Uploaded</dt><dd>{new Date(selected.createdAt).toLocaleString()}</dd></div><div><dt>File type</dt><dd>{selected.mimeType}</dd></div><div><dt>Checksum</dt><dd className="mono">{selected.checksum}</dd></div><div><dt>Your access</dt><dd>{selected.accessLevel}</dd></div>{selected.errorMessage && <div><dt>Processing error</dt><dd>{selected.errorMessage}</dd></div>}</dl>
            {selected.status === 'COMPLETED' && <div className="chunk-preview"><div className="chunk-preview-heading"><strong>Extracted chunks</strong><span>{chunkTotal} total</span></div>{chunks.slice(0, 3).map((chunk) => <article key={chunk.id}><div><span>Chunk {chunk.chunkIndex + 1}</span>{chunk.metadata.section && <span>{chunk.metadata.section}</span>}</div><p>{chunk.content}</p></article>)}{chunkTotal > 3 && <small>Showing 3 of {chunkTotal}. The authorized chunks API returns up to 100 per request.</small>}</div>}
            <div className="document-actions"><button className="button secondary" onClick={() => void download(selected)}>Download</button>{selected.accessLevel === 'MANAGE' && <>
              <label className="button secondary replace-document-button">Replace<input type="file" accept={ACCEPTED_FORMATS} disabled={uploading} onChange={(event) => { const nextFile = event.target.files?.[0]; if (nextFile) void replace(nextFile); event.currentTarget.value = ''; }} /></label>
              <button className="button danger" onClick={() => void remove(selected)}>Delete</button>
            </>}</div>
          </div>
        </section> : <section className="panel empty-detail document-empty-detail">Select a document to see its details and available actions.</section>}

        {selected?.accessLevel === 'MANAGE' && <section className="panel detail-panel">
          <div className="panel-heading"><div><h2>Document access</h2><p>Grant read or manage access by organization role.</p></div></div>
          <form className="tenant-form permission-form" onSubmit={(event) => void grantRolePermission(event)}>
            <label>Organization role<select value={role} onChange={(event) => setRole(event.target.value)}><option value="MANAGER">Manager</option><option value="EMPLOYEE">Employee</option><option value="VIEWER">Viewer</option></select></label>
            <label>Permission<select value={permissionLevel} onChange={(event) => setPermissionLevel(event.target.value as typeof permissionLevel)}><option value="READ">Read</option><option value="MANAGE">Manage</option></select></label>
            <button className="button primary" disabled={savingPermission}>{savingPermission ? 'Saving…' : 'Grant access'}</button>
          </form>
          {permissions.length > 0 ? <div className="permission-list">{permissions.map((permission) => <div className="permission-row" key={permission.id}><span><strong>{permission.principalId.replaceAll('_', ' ').toLowerCase()}</strong><small>{permission.principalType} · {permission.permission}</small></span><button className="text-button" onClick={() => void revokePermission(permission.id)}>Revoke</button></div>)}</div> : <p className="permission-empty">No explicit access grants. The uploader and tenant administrators can manage this document.</p>}
        </section>}
      </div>
    </div>
  </>;
}
