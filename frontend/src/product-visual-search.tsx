import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';

type Props = {
  session: AuthResponse;
  onAccessToken: (token: string) => void;
};

type ProductMatch = {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  price: string;
  currency: string;
  matchingImageId: string;
  caption: string | null;
  similarity: number;
};

type SearchResult = {
  items: ProductMatch[];
  page: number;
  limit: number;
  total: number;
};

function messageFrom(
  body: { message?: string | string[] } | null,
  status: number,
) {
  return Array.isArray(body?.message)
    ? body.message.join(', ')
    : body?.message || `Request failed (${status})`;
}

export default function ProductVisualSearch({ session, onAccessToken }: Props) {
  const [mode, setMode] = useState<'text' | 'image'>('text');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');

  async function search(event?: FormEvent<HTMLFormElement>, page = 1) {
    event?.preventDefault();
    if (searching) return;
    if (mode === 'text' && !query.trim()) return;
    if (mode === 'image' && !file) return;

    setSearching(true);
    setError('');
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '20',
      });
      if (category.trim()) params.set('category', category.trim());
      if (minPrice) params.set('minPrice', minPrice);
      if (maxPrice) params.set('maxPrice', maxPrice);
      let response: Response;
      if (mode === 'image') {
        const form = new FormData();
        form.set('file', file as File);
        if (category.trim()) form.set('category', category.trim());
        if (minPrice) form.set('minPrice', minPrice);
        if (maxPrice) form.set('maxPrice', maxPrice);
        form.set('page', String(page));
        form.set('limit', '20');
        response = await authenticatedFetch(
          '/api/v1/products/visual-search',
          session.accessToken,
          onAccessToken,
          { method: 'POST', body: form },
        );
      } else {
        params.set('query', query.trim());
        response = await authenticatedFetch(
          `/api/v1/products/visual-search?${params.toString()}`,
          session.accessToken,
          onAccessToken,
        );
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string | string[];
        } | null;
        throw new Error(messageFrom(body, response.status));
      }
      setResult((await response.json()) as SearchResult);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Product search failed.',
      );
    } finally {
      setSearching(false);
    }
  }

  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    async function loadPreviews() {
      if (!result?.items.length) {
        setPreviews({});
        return;
      }
      try {
        const entries = await Promise.all(
          result.items.map(async (item) => {
            const response = await authenticatedFetch(
              `/api/v1/products/${item.id}/images/${item.matchingImageId}/download`,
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
            urls.push(url);
            return [item.id, url] as const;
          }),
        );
        if (active) setPreviews(Object.fromEntries(entries));
      } catch (caught) {
        if (active) {
          setError(
            caught instanceof Error
              ? caught.message
              : 'Could not load product previews.',
          );
        }
      }
    }
    void loadPreviews();
    return () => {
      active = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [result, session.accessToken, onAccessToken]);

  const pageCount = result
    ? Math.max(1, Math.ceil(result.total / result.limit))
    : 1;

  return (
    <section className="panel product-visual-search">
      <div className="panel-heading">
        <div>
          <h2>Product visual search</h2>
          <p>Find catalog products by text description or a reference image.</p>
        </div>
      </div>
      <form
        className="product-search-form"
        onSubmit={(event) => void search(event)}
      >
        <div
          className="product-search-mode"
          role="group"
          aria-label="Search type"
        >
          <button
            type="button"
            className={mode === 'text' ? 'selected' : ''}
            aria-pressed={mode === 'text'}
            onClick={() => setMode('text')}
          >
            Search by text
          </button>
          <button
            type="button"
            className={mode === 'image' ? 'selected' : ''}
            aria-pressed={mode === 'image'}
            onClick={() => setMode('image')}
          >
            Search by image
          </button>
        </div>
        {mode === 'text' ? (
          <label>
            Describe the product
            <input
              type="search"
              maxLength={1000}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="A black leather handbag with gold hardware"
            />
          </label>
        ) : (
          <label>
            Choose a reference image
            <input
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </label>
        )}
        <div className="product-search-filters">
          <label>
            Category
            <input
              maxLength={120}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              placeholder="Any category"
            />
          </label>
          <label>
            Minimum price
            <input
              inputMode="decimal"
              pattern="[0-9]+([.][0-9]{1,2})?"
              value={minPrice}
              onChange={(event) => setMinPrice(event.target.value)}
              placeholder="0.00"
            />
          </label>
          <label>
            Maximum price
            <input
              inputMode="decimal"
              pattern="[0-9]+([.][0-9]{1,2})?"
              value={maxPrice}
              onChange={(event) => setMaxPrice(event.target.value)}
              placeholder="Optional"
            />
          </label>
          <button
            className="button primary"
            disabled={searching || (mode === 'text' ? !query.trim() : !file)}
          >
            {searching ? 'Searching…' : 'Search catalog'}
          </button>
        </div>
      </form>

      {error && (
        <div className="alert error product-search-error" role="alert">
          <span>!</span>
          {error}
        </div>
      )}
      {result && (
        <>
          {result.items.length === 0 ? (
            <div className="empty-state">
              <strong>No matching products</strong>
              <span>Try a different query or adjust your filters.</span>
            </div>
          ) : (
            <div className="product-search-grid">
              {result.items.map((item) => (
                <article className="product-search-card" key={item.id}>
                  {previews[item.id] ? (
                    <img src={previews[item.id]} alt={item.name} />
                  ) : (
                    <div className="product-search-image-placeholder">
                      Loading preview…
                    </div>
                  )}
                  <div className="product-search-card-body">
                    <div className="product-search-title">
                      <strong>{item.name}</strong>
                      <span>{Math.round(item.similarity * 100)}%</span>
                    </div>
                    <small>
                      {item.sku} · {item.category}
                    </small>
                    <strong className="product-search-price">
                      {new Intl.NumberFormat(undefined, {
                        style: 'currency',
                        currency: item.currency,
                      }).format(Number(item.price))}
                    </strong>
                    <p>{item.description}</p>
                    {item.caption && (
                      <small className="product-search-caption">
                        {item.caption}
                      </small>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
          {pageCount > 1 && (
            <div className="product-search-pagination">
              <button
                type="button"
                className="button secondary"
                disabled={searching || result.page <= 1}
                onClick={() => void search(undefined, result.page - 1)}
              >
                Previous
              </button>
              <span>
                Page {result.page} of {pageCount} · {result.total} products
              </span>
              <button
                type="button"
                className="button secondary"
                disabled={searching || result.page >= pageCount}
                onClick={() => void search(undefined, result.page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
