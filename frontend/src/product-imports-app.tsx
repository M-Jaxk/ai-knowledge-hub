import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';

type Props = {
  session: AuthResponse;
  onAccessToken: (token: string) => void;
};

type Validation = {
  valid: boolean;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  errors: Array<{ row: number; sku?: string; message: string }>;
  warnings: string[];
};

type ImportSummary = {
  id: string;
  status: string;
  csvFilename: string;
  zipFilename: string;
  totalItems: number;
  processedItems: number;
  failedItems: number;
  progressPercent: number;
  createdAt: string;
};

type ImportItem = {
  id: string;
  rowNumber: number;
  sku: string;
  status: string;
  errorMessage: string | null;
  retryCount: number;
  textEmbeddingStatus: string;
  textEmbeddingError: string | null;
  retryAfter: string | null;
  product: {
    images: Array<{
      id: string;
      sourceFilename: string | null;
      status: string;
      captionStatus: string;
      captionError: string | null;
      embeddingStatus: string;
      embeddingError: string | null;
    }>;
  } | null;
};

type ImportDetail = ImportSummary & {
  items: ImportItem[];
};

function messageFrom(
  body: { message?: string | string[] } | null,
  status: number,
) {
  return Array.isArray(body?.message)
    ? body.message.join(', ')
    : body?.message || `Request failed (${status})`;
}

function isActive(status: string) {
  return ['UPLOADED', 'QUEUED', 'PROCESSING'].includes(status);
}

export default function ProductImportsApp({ session, onAccessToken }: Props) {
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [jobs, setJobs] = useState<ImportSummary[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<ImportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const uploadForm = useRef<HTMLFormElement>(null);

  const request = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const response = await authenticatedFetch(
        `/api/v1/product-imports${path}`,
        session.accessToken,
        onAccessToken,
        init,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string | string[];
        } | null;
        throw new Error(messageFrom(body, response.status));
      }
      return response.json() as Promise<T>;
    },
    [session.accessToken, onAccessToken],
  );

  const loadJobs = useCallback(
    async (showLoading = false) => {
      if (showLoading) setLoading(true);
      const result = await request<{ items: ImportSummary[] }>(
        '/?page=1&limit=50',
      );
      setJobs(result.items);
      setLoading(false);
      return result.items;
    },
    [request],
  );

  const loadDetail = useCallback(
    async (id: string) => {
      if (!id) return;
      const result = await request<ImportDetail>(`/${id}`);
      setDetail(result);
      return result;
    },
    [request],
  );

  useEffect(() => {
    let active = true;
    void loadJobs(true)
      .then((items) => {
        if (active && !selectedId && items[0]) setSelectedId(items[0].id);
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(
            caught instanceof Error
              ? caught.message
              : 'Could not load imports.',
          );
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [loadJobs, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId).catch((caught: unknown) => {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not load import details.',
      );
    });
  }, [loadDetail, selectedId]);

  useEffect(() => {
    if (!jobs.some((job) => isActive(job.status))) return;
    const timer = window.setInterval(() => {
      void loadJobs()
        .then((items) => {
          if (selectedId && items.some((job) => job.id === selectedId)) {
            void loadDetail(selectedId).catch(() => undefined);
          }
        })
        .catch((caught: unknown) => {
          setError(
            caught instanceof Error ? caught.message : 'Import refresh failed.',
          );
        });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [jobs, loadJobs, loadDetail, selectedId]);

  async function validateFiles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csvFile || !zipFile || working) return;
    setWorking(true);
    setError('');
    setNotice('');
    setValidation(null);
    try {
      const form = new FormData();
      form.set('csvFile', csvFile);
      form.set('zipFile', zipFile);
      const result = await request<Validation>('/validate', {
        method: 'POST',
        body: form,
      });
      setValidation(result);
      setNotice(
        result.valid
          ? 'Files are valid and ready to import.'
          : 'Review the validation errors before starting the import.',
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Validation failed.');
    } finally {
      setWorking(false);
    }
  }

  async function startImport() {
    if (!csvFile || !zipFile || !validation?.valid || working) return;
    setWorking(true);
    setError('');
    setNotice('');
    try {
      const form = new FormData();
      form.set('csvFile', csvFile);
      form.set('zipFile', zipFile);
      const created = await request<{ importId: string }>('', {
        method: 'POST',
        body: form,
      });
      setSelectedId(created.importId);
      setCsvFile(null);
      setZipFile(null);
      setValidation(null);
      uploadForm.current?.reset();
      setNotice('Import queued. Progress will refresh automatically.');
      await loadJobs();
      await loadDetail(created.importId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not start import.',
      );
    } finally {
      setWorking(false);
    }
  }

  async function download(path: string, filename: string) {
    const response = await authenticatedFetch(
      `/api/v1/product-imports${path}`,
      session.accessToken,
      onAccessToken,
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        message?: string | string[];
      } | null;
      throw new Error(messageFrom(body, response.status));
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function runJobAction(id: string, action: 'retry' | 'cancel') {
    setError('');
    setNotice('');
    try {
      const result = await request<{ status: string; retriedItems?: number }>(
        `/${id}/${action}`,
        { method: 'POST' },
      );
      setNotice(
        action === 'retry'
          ? `Queued ${result.retriedItems ?? 0} failed row(s) for retry.`
          : 'Import cancelled.',
      );
      await loadJobs();
      await loadDetail(id);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : `Could not ${action} import.`,
      );
    }
  }

  async function downloadTemplate() {
    try {
      await download('/template', 'product-import-template.csv');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not download template.',
      );
    }
  }

  async function downloadErrors(id: string) {
    try {
      await download(`/${id}/errors`, `product-import-${id}-errors.csv`);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not download error report.',
      );
    }
  }

  const pendingCount =
    detail?.items.filter((item) =>
      ['PENDING', 'PROCESSING'].includes(item.status),
    ).length ?? 0;
  const retryReady =
    detail?.items.some(
      (item) =>
        item.status === 'FAILED' &&
        item.retryCount < 3 &&
        (!item.retryAfter || new Date(item.retryAfter).getTime() <= Date.now()),
    ) ?? false;
  const cancelledCount =
    detail?.items.filter((item) => item.status === 'CANCELLED').length ?? 0;

  return (
    <div className="product-imports-app">
      <div className="heading-row document-heading">
        <div>
          <p className="eyebrow">PRODUCT CATALOG</p>
          <h1>Bulk imports</h1>
          <p className="subtitle">
            Validate a product CSV and image ZIP, then monitor product, image,
            and AI indexing work.
          </p>
        </div>
        <button
          type="button"
          className="button secondary"
          onClick={() => void downloadTemplate()}
        >
          Download CSV template
        </button>
      </div>

      {error && (
        <div className="alert error" role="alert">
          <span>!</span>
          {error}
        </div>
      )}
      {notice && (
        <div className="alert success" role="status">
          <span>✓</span>
          {notice}
        </div>
      )}

      <div className="product-imports-layout">
        <section className="panel product-import-upload">
          <div className="panel-heading">
            <div>
              <h2>Upload products</h2>
              <p>CSV rows and matching JPEG, PNG, or WebP images in a ZIP</p>
            </div>
          </div>
          <form
            ref={uploadForm}
            className="product-import-form"
            onSubmit={(event) => void validateFiles(event)}
          >
            <label>
              Product CSV
              <input
                type="file"
                accept=".csv,text/csv"
                required
                onChange={(event) => {
                  setCsvFile(event.target.files?.[0] ?? null);
                  setValidation(null);
                }}
              />
            </label>
            <label>
              Product images ZIP
              <input
                type="file"
                accept=".zip,application/zip"
                required
                onChange={(event) => {
                  setZipFile(event.target.files?.[0] ?? null);
                  setValidation(null);
                }}
              />
            </label>
            <p className="product-import-hint">
              Limits: CSV 5 MB · ZIP 100 MB · 500 images · 10 MB per image.
            </p>
            <div className="form-actions">
              <button
                className="button secondary"
                disabled={!csvFile || !zipFile || working}
              >
                {working ? 'Validating…' : 'Validate files'}
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!validation?.valid || working}
                onClick={() => void startImport()}
              >
                {working ? 'Working…' : 'Start import'}
              </button>
            </div>
          </form>

          {validation && (
            <div className="product-import-validation">
              <div className="import-stat-grid">
                <div>
                  <small>Total rows</small>
                  <strong>{validation.totalRows}</strong>
                </div>
                <div>
                  <small>Valid</small>
                  <strong>{validation.validRows}</strong>
                </div>
                <div>
                  <small>Invalid</small>
                  <strong>{validation.invalidRows}</strong>
                </div>
              </div>
              {validation.errors.length > 0 && (
                <div className="import-issue-list">
                  <h3>Validation errors</h3>
                  {validation.errors.map((item, index) => (
                    <p key={`${item.row}-${index}`}>
                      <strong>
                        Row {item.row}
                        {item.sku ? ` · ${item.sku}` : ''}
                      </strong>{' '}
                      {item.message}
                    </p>
                  ))}
                </div>
              )}
              {validation.warnings.map((warning, index) => (
                <p className="import-warning" key={`${warning}-${index}`}>
                  {warning}
                </p>
              ))}
            </div>
          )}
        </section>

        <section className="panel product-import-jobs">
          <div className="panel-heading">
            <div>
              <h2>Import history</h2>
              <p>
                {jobs.length} recent organization import
                {jobs.length === 1 ? '' : 's'}
              </p>
            </div>
            <button
              type="button"
              className="text-button"
              onClick={() => void loadJobs()}
              disabled={loading}
            >
              Refresh
            </button>
          </div>
          {loading && jobs.length === 0 ? (
            <div className="empty-state">
              <span className="loader" /> Loading imports…
            </div>
          ) : jobs.length === 0 ? (
            <div className="empty-state">
              <strong>No imports yet</strong>
              <span>
                Validate a CSV and ZIP to create your first import job.
              </span>
            </div>
          ) : (
            <div className="import-job-list">
              {jobs.map((job) => (
                <button
                  type="button"
                  className={`import-job-row ${selectedId === job.id ? 'selected' : ''}`}
                  key={job.id}
                  onClick={() => setSelectedId(job.id)}
                >
                  <span className="import-job-title">
                    <strong>{job.csvFilename}</strong>
                    <small>{new Date(job.createdAt).toLocaleString()}</small>
                  </span>
                  <span className={`import-status ${job.status.toLowerCase()}`}>
                    {job.status.replaceAll('_', ' ')}
                  </span>
                  <span className="import-job-progress">
                    <span>
                      <i style={{ width: `${job.progressPercent}%` }} />
                    </span>
                    <small>
                      {job.processedItems} complete · {job.failedItems} failed /{' '}
                      {job.totalItems}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}

          {detail && (
            <div className="import-detail">
              <div className="panel-heading import-detail-heading">
                <div>
                  <h3>Selected import</h3>
                  <p>{detail.zipFilename}</p>
                </div>
                <span
                  className={`import-status ${detail.status.toLowerCase()}`}
                >
                  {detail.status.replaceAll('_', ' ')}
                </span>
              </div>
              <div className="import-progress-bar">
                <span style={{ width: `${detail.progressPercent}%` }} />
              </div>
              <div className="import-stat-grid">
                <div>
                  <small>Progress</small>
                  <strong>{detail.progressPercent}%</strong>
                </div>
                <div>
                  <small>Complete</small>
                  <strong>{detail.processedItems}</strong>
                </div>
                <div>
                  <small>Failed</small>
                  <strong>{detail.failedItems}</strong>
                </div>
                <div>
                  <small>Pending</small>
                  <strong>{pendingCount}</strong>
                </div>
                <div>
                  <small>Cancelled</small>
                  <strong>{cancelledCount}</strong>
                </div>
              </div>
              <div className="form-actions">
                {(detail.status === 'FAILED' ||
                  detail.status === 'PARTIALLY_COMPLETED') && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={!retryReady}
                    onClick={() => void runJobAction(detail.id, 'retry')}
                  >
                    Retry failed rows
                  </button>
                )}
                {isActive(detail.status) && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => void runJobAction(detail.id, 'cancel')}
                  >
                    Cancel import
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void downloadErrors(detail.id)}
                >
                  Download error CSV
                </button>
              </div>
              <div className="import-items">
                <div className="import-item-header">
                  <span>Row / SKU</span>
                  <span>Status and processing errors</span>
                </div>
                {detail.items.map((item) => {
                  const failures = [
                    item.errorMessage,
                    item.textEmbeddingError,
                    ...(item.product?.images.flatMap((image) => [
                      image.captionError &&
                        `${image.sourceFilename ?? 'Image'} caption: ${image.captionError}`,
                      image.embeddingError &&
                        `${image.sourceFilename ?? 'Image'} embedding: ${image.embeddingError}`,
                    ]) ?? []),
                  ].filter((value): value is string => Boolean(value));
                  return (
                    <div className="import-item-row" key={item.id}>
                      <span>
                        <strong>
                          {item.rowNumber} · {item.sku}
                        </strong>{' '}
                        <small>
                          {item.retryCount} retries
                          {item.retryAfter && item.status === 'FAILED'
                            ? ` · retry ${new Date(item.retryAfter).toLocaleTimeString()}`
                            : ''}
                        </small>
                      </span>
                      <span>
                        <b
                          className={`import-status ${item.status.toLowerCase()}`}
                        >
                          {item.status}
                        </b>
                        <small>
                          Text {item.textEmbeddingStatus.toLowerCase()} ·{' '}
                          {item.product?.images.length ?? 0} image(s)
                        </small>
                        {failures.map((failure, index) => (
                          <small
                            className="import-error-text"
                            key={`${failure}-${index}`}
                          >
                            {failure}
                          </small>
                        ))}
                        {item.product?.images.map((image) => (
                          <small key={image.id}>
                            {image.sourceFilename ?? 'Image'} · caption{' '}
                            {image.captionStatus.toLowerCase()} · image vector{' '}
                            {image.embeddingStatus.toLowerCase()}
                          </small>
                        ))}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
