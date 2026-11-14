import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';
import ProductVisualSearch from './product-visual-search';

type ImageRecord = {
  id: string;
  uploadedById: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  status: 'PENDING_PROCESSING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  caption: string | null;
  errorMessage: string | null;
  createdAt: string;
  similarity?: number;
};

type Props = {
  session: AuthResponse;
  onAccessToken: (token: string) => void;
};

function errorMessage(
  body: { message?: string | string[] } | null,
  status: number,
): string {
  return Array.isArray(body?.message)
    ? body.message.join(', ')
    : body?.message || `Request failed (${status})`;
}

export default function ImagesApp({ session, onAccessToken }: Props) {
  const [images, setImages] = useState<ImageRecord[]>([]);
  const [results, setResults] = useState<ImageRecord[] | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canUpload =
    session.tenant?.role === 'TENANT_ADMIN' ||
    session.tenant?.role === 'MANAGER' ||
    session.tenant?.role === 'EMPLOYEE';
  const visibleImages = useMemo(() => results ?? images, [images, results]);

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await authenticatedFetch(
      `/api/v1/images${path}`,
      session.accessToken,
      onAccessToken,
      init,
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        message?: string | string[];
      } | null;
      throw new Error(errorMessage(body, response.status));
    }
    return response.json() as Promise<T>;
  }

  async function loadImages() {
    setLoading(true);
    try {
      const response = await request<{ items: ImageRecord[] }>(
        '?page=1&limit=100',
      );
      setImages(response.items);
      setError('');
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not load images.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadImages();
  }, [session.user.id]);

  useEffect(() => {
    let active = true;
    const objectUrls: string[] = [];
    async function loadThumbnails() {
      const completed = visibleImages.filter(
        (image) => image.status === 'COMPLETED',
      );
      if (!completed.length) {
        setThumbnails({});
        return;
      }

      try {
        const entries = await Promise.all(
          completed.map(async (image) => {
            const response = await authenticatedFetch(
              `/api/v1/images/${image.id}/download`,
              session.accessToken,
              onAccessToken,
            );
            if (!response.ok) {
              const body = (await response.json().catch(() => null)) as {
                message?: string | string[];
              } | null;
              throw new Error(errorMessage(body, response.status));
            }
            const url = URL.createObjectURL(await response.blob());
            objectUrls.push(url);
            return [image.id, url] as const;
          }),
        );
        if (active) {
          setThumbnails(Object.fromEntries(entries));
        }
      } catch (caught) {
        if (active) {
          setError(
            caught instanceof Error
              ? caught.message
              : 'Could not load image previews.',
          );
        }
      }
    }
    void loadThumbnails();

    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [visibleImages, session.accessToken, onAccessToken]);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = query.trim();
    if (!value || searching) return;
    setSearching(true);
    setError('');
    try {
      const params = new URLSearchParams({ query: value, topK: '30' });
      const response = await request<{ results: ImageRecord[] }>(
        `/search?${params.toString()}`,
      );
      setResults(response.results);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Image search failed.',
      );
    } finally {
      setSearching(false);
    }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || uploading) return;
    const form = event.currentTarget;
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const data = new FormData();
      data.set('file', file);
      if (title.trim()) data.set('title', title.trim());
      await request<ImageRecord>('', { method: 'POST', body: data });
      setTitle('');
      setFile(null);
      form.reset();
      setResults(null);
      setQuery('');
      setNotice('Image uploaded. Ollama is indexing its visual content.');
      await loadImages();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Image upload failed.',
      );
    } finally {
      setUploading(false);
    }
  }

  async function deleteImage(image: ImageRecord) {
    if (!window.confirm(`Delete “${image.title}”?`)) return;
    setError('');
    try {
      await request(`/${image.id}`, { method: 'DELETE' });
      setImages((current) => current.filter((item) => item.id !== image.id));
      setResults(
        (current) => current?.filter((item) => item.id !== image.id) ?? null,
      );
      setNotice('Image deleted.');
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not delete image.',
      );
    }
  }

  return (
    <div className="image-search-app">
      <div className="heading-row document-heading">
        <div>
          <p className="eyebrow">IMAGE LIBRARY</p>
          <h1>Image Search</h1>
          <p className="subtitle">
            Search uploaded images by describing what they show. Image and query
            embeddings use a shared visual-text space, separate from document
            search.
          </p>
        </div>
        <button
          type="button"
          className="button secondary"
          onClick={() => void loadImages()}
          disabled={loading}
        >
          Refresh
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

      <ProductVisualSearch session={session} onAccessToken={onAccessToken} />

      <div className="image-search-layout">
        <section className="panel image-search-panel">
          <div className="panel-heading">
            <div>
              <h2>Search images</h2>
              <p>Text-to-image semantic search</p>
            </div>
          </div>
          <form
            className="image-query-form"
            onSubmit={(event) => void search(event)}
          >
            <label>
              Describe the image you are looking for
              <input
                type="search"
                maxLength={1000}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="e.g. a red bicycle parked on a city street"
              />
            </label>
            <div className="image-query-actions">
              <button
                className="button primary"
                disabled={!query.trim() || searching}
              >
                {searching ? 'Searching…' : 'Search images'}
              </button>
              {results && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setResults(null)}
                >
                  Show all images
                </button>
              )}
            </div>
          </form>

          {canUpload ? (
            <form
              className="image-upload-form"
              onSubmit={(event) => void upload(event)}
            >
              <h3>Add an image</h3>
              <label>
                Image title <span className="optional">Optional</span>
                <input
                  maxLength={200}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Use the filename if empty"
                />
              </label>
              <label>
                JPEG, PNG, or WebP · up to 10 MB
                <input
                  required
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                />
              </label>
              <button className="button primary" disabled={!file || uploading}>
                {uploading ? 'Uploading…' : 'Upload image'}
              </button>
            </form>
          ) : (
            <p className="image-upload-restriction">
              Your role can search images but cannot upload them.
            </p>
          )}
        </section>

        <section className="panel image-results-panel">
          <div className="panel-heading">
            <div>
              <h2>{results ? 'Search results' : 'Organization images'}</h2>
              <p>
                {results
                  ? `${results.length} matching image${results.length === 1 ? '' : 's'}`
                  : `${images.length} image${images.length === 1 ? '' : 's'}`}
              </p>
            </div>
          </div>
          {loading && images.length === 0 ? (
            <div className="empty-state">
              <span className="loader" /> Loading images…
            </div>
          ) : visibleImages.length === 0 ? (
            <div className="empty-state image-empty-state">
              <strong>
                {results ? 'No matching images' : 'No images uploaded yet'}
              </strong>
              <span>
                {results
                  ? 'Try another description or upload more images.'
                  : 'Upload JPEG, PNG, or WebP images to enable visual search.'}
              </span>
            </div>
          ) : (
            <div className="image-card-grid">
              {visibleImages.map((image) => (
                <article className="image-card" key={image.id}>
                  {thumbnails[image.id] ? (
                    <img src={thumbnails[image.id]} alt={image.title} />
                  ) : (
                    <div className="image-card-placeholder">
                      {image.status === 'FAILED'
                        ? 'Indexing failed'
                        : image.status === 'COMPLETED'
                          ? 'Loading preview…'
                          : 'Indexing image…'}
                    </div>
                  )}
                  <div className="image-card-content">
                    <div className="image-card-title">
                      <strong>{image.title}</strong>
                      <span
                        className={`document-status ${image.status.toLowerCase()}`}
                      >
                        {image.status.replaceAll('_', ' ').toLowerCase()}
                      </span>
                    </div>
                    <small>{image.originalFilename}</small>
                    {image.caption && <p>{image.caption}</p>}
                    {image.errorMessage && (
                      <p className="image-card-error">{image.errorMessage}</p>
                    )}
                    {typeof image.similarity === 'number' && (
                      <small>
                        {Math.round(image.similarity * 100)}% similarity
                      </small>
                    )}
                    {(image.uploadedById === session.user.id ||
                      session.tenant?.role === 'TENANT_ADMIN' ||
                      session.user.platformRole === 'SUPER_ADMIN') && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => void deleteImage(image)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
