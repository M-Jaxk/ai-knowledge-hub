import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';

type Conversation = {
  id: string;
  title: string;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: string;
  updatedAt: string;
};

type Citation = {
  id?: string;
  documentId: string;
  chunkId: string;
  pageNumber: number | null;
  excerpt: string;
};

type ChatMessage = {
  id: string;
  role: 'USER' | 'ASSISTANT' | 'SYSTEM';
  content: string;
  createdAt: string;
  citations: Citation[];
};

type DocumentOption = {
  id: string;
  title: string;
  status: string;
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

function answerText(content: string): string {
  return content
    .replace(/\s*\[source:\d+\]/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export default function ChatApp({ session, onAccessToken }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [documents, setDocuments] = useState<DocumentOption[]>([]);
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const threadRef = useRef<HTMLDivElement | null>(null);

  const selected = conversations.find((item) => item.id === selectedId) ?? null;
  const completedDocuments = documents.filter(
    (document) => document.status === 'COMPLETED',
  );

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await authenticatedFetch(
      `/api/v1${path}`,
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
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  async function loadConversations(preferredId?: string | null) {
    setLoadingList(true);
    try {
      const result = await request<{ items: Conversation[]; total: number }>(
        '/conversations?page=1&limit=50',
      );
      setConversations(result.items);
      const nextId =
        preferredId && result.items.some((item) => item.id === preferredId)
          ? preferredId
          : (result.items[0]?.id ?? null);
      setSelectedId(nextId);
      setError('');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not load conversations.',
      );
    } finally {
      setLoadingList(false);
    }
  }

  async function loadMessages(conversationId: string) {
    setLoadingMessages(true);
    try {
      const result = await request<{ items: ChatMessage[] }>(
        `/conversations/${conversationId}/messages?page=1&limit=100`,
      );
      setMessages(result.items);
      setError('');
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not load messages.',
      );
      setMessages([]);
    } finally {
      setLoadingMessages(false);
    }
  }

  async function loadDocuments() {
    try {
      const result = await request<{ items: DocumentOption[] }>(
        '/documents?page=1&limit=100',
      );
      setDocuments(result.items);
    } catch {
      setDocuments([]);
    }
  }

  useEffect(() => {
    void loadConversations();
    void loadDocuments();
  }, [session.user.id]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return;
    }
    void loadMessages(selectedId);
  }, [selectedId]);

  useEffect(() => {
    const node = threadRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, sending]);

  async function startConversation() {
    setError('');
    setNotice('');
    try {
      const created = await request<Conversation>('/conversations', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConversations((current) => [
        created,
        ...current.filter((item) => item.id !== created.id),
      ]);
      setSelectedId(created.id);
      setMessages([]);
      setNotice('New conversation ready. Ask a question about your documents.');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not create a conversation.',
      );
    }
  }

  async function deleteConversation(conversationId: string) {
    if (!window.confirm('Delete this conversation?')) return;
    setError('');
    setNotice('');
    try {
      await request(`/conversations/${conversationId}`, { method: 'DELETE' });
      const remaining = conversations.filter(
        (item) => item.id !== conversationId,
      );
      setConversations(remaining);
      const nextId = remaining[0]?.id ?? null;
      setSelectedId(nextId);
      if (!nextId) setMessages([]);
      setNotice('Conversation deleted.');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not delete conversation.',
      );
    }
  }

  async function sendQuestion(event?: FormEvent) {
    event?.preventDefault();
    const question = draft.trim();
    if (!question || sending) return;

    setSending(true);
    setError('');
    setNotice('');

    try {
      let conversationId = selectedId;
      if (!conversationId) {
        const created = await request<Conversation>('/conversations', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        conversationId = created.id;
        setConversations((current) => [created, ...current]);
        setSelectedId(created.id);
      }

      const optimisticId = `local-${Date.now()}`;
      setMessages((current) => [
        ...current,
        {
          id: optimisticId,
          role: 'USER',
          content: question,
          createdAt: new Date().toISOString(),
          citations: [],
        },
      ]);
      setDraft('');

      const answer = await request<{
        conversationId: string;
        userMessageId: string;
        messageId: string;
        answer: string;
        citations: Citation[];
        model: string;
      }>(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          message: question,
          ...(selectedDocumentIds.length > 0
            ? { documentIds: selectedDocumentIds }
            : {}),
        }),
      });

      setMessages((current) => [
        ...current.filter((item) => item.id !== optimisticId),
        {
          id: answer.userMessageId,
          role: 'USER',
          content: question,
          createdAt: new Date().toISOString(),
          citations: [],
        },
        {
          id: answer.messageId,
          role: 'ASSISTANT',
          content: answer.answer,
          createdAt: new Date().toISOString(),
          citations: answer.citations,
        },
      ]);

      setConversations((current) => {
        const title =
          current.find((item) => item.id === conversationId)?.title ===
          'New conversation'
            ? question.length <= 80
              ? question
              : `${question.slice(0, 77).trimEnd()}...`
            : (current.find((item) => item.id === conversationId)?.title ??
              'Conversation');
        const updated: Conversation = {
          id: conversationId!,
          title,
          status: 'ACTIVE',
          createdAt:
            current.find((item) => item.id === conversationId)?.createdAt ??
            new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        return [
          updated,
          ...current.filter((item) => item.id !== conversationId),
        ];
      });
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not get an answer.',
      );
      void (selectedId ? loadMessages(selectedId) : Promise.resolve());
    } finally {
      setSending(false);
    }
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendQuestion();
    }
  }

  function toggleDocument(documentId: string) {
    setSelectedDocumentIds((current) =>
      current.includes(documentId)
        ? current.filter((id) => id !== documentId)
        : [...current, documentId],
    );
  }

  return (
    <div className="chat-app">
      <div className="heading-row document-heading">
        <div>
          <p className="eyebrow">ASK YOUR KNOWLEDGE</p>
          <h1>Chat</h1>
          <p className="subtitle">
            Ask questions about documents your organization has uploaded.
            Answers include source excerpts.
          </p>
        </div>
        <div className="document-heading-actions">
          <button
            type="button"
            className="button primary"
            onClick={() => void startConversation()}
          >
            New chat
          </button>
        </div>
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

      {completedDocuments.length === 0 && (
        <div className="ingestion-notice" role="status">
          <span className="ingestion-notice-icon">▤</span>
          <div>
            <strong>No completed documents yet</strong>
            <p>
              Upload and wait for a document to reach Completed status before
              asking questions. Chat is available for TENANT_ADMIN and other
              tenant roles.
            </p>
          </div>
        </div>
      )}

      <div className="chat-layout">
        <section className="panel chat-list-panel">
          <div className="panel-heading">
            <div>
              <h2>Conversations</h2>
              <p>
                {conversations.length} chat
                {conversations.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>
          {loadingList ? (
            <div className="empty-state">
              <span className="loader" /> Loading conversations…
            </div>
          ) : conversations.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">✧</div>
              <strong>No conversations yet</strong>
              <span>Start a chat to ask about your uploaded knowledge.</span>
              <button
                type="button"
                className="button primary"
                onClick={() => void startConversation()}
              >
                Start chatting
              </button>
            </div>
          ) : (
            <div className="chat-list">
              {conversations.map((conversation) => (
                <button
                  key={conversation.id}
                  type="button"
                  className={`chat-row ${selectedId === conversation.id ? 'selected' : ''}`}
                  onClick={() => setSelectedId(conversation.id)}
                >
                  <span className="chat-row-icon">✧</span>
                  <span className="chat-row-content">
                    <strong>{conversation.title}</strong>
                    <small>
                      {new Date(conversation.updatedAt).toLocaleString()}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="panel chat-thread-panel">
          <div className="panel-heading">
            <div>
              <h2>{selected?.title ?? 'New conversation'}</h2>
              <p>
                {selected
                  ? 'Grounded answers from your authorized documents'
                  : 'Ask a question to start'}
              </p>
            </div>
            {selected && (
              <button
                type="button"
                className="button secondary small"
                onClick={() => void deleteConversation(selected.id)}
              >
                Delete
              </button>
            )}
          </div>

          {completedDocuments.length > 0 && (
            <div className="chat-scope">
              <span>Search in</span>
              <div className="chat-scope-options">
                <button
                  type="button"
                  className={`chat-scope-chip ${selectedDocumentIds.length === 0 ? 'active' : ''}`}
                  onClick={() => setSelectedDocumentIds([])}
                >
                  All documents
                </button>
                {completedDocuments.map((document) => (
                  <button
                    key={document.id}
                    type="button"
                    className={`chat-scope-chip ${selectedDocumentIds.includes(document.id) ? 'active' : ''}`}
                    onClick={() => toggleDocument(document.id)}
                  >
                    {document.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="chat-thread" ref={threadRef}>
            {loadingMessages ? (
              <div className="empty-state">
                <span className="loader" /> Loading messages…
              </div>
            ) : messages.length === 0 ? (
              <div className="empty-state chat-empty-thread">
                <div className="empty-icon">⌕</div>
                <strong>Ask about your knowledge base</strong>
                <span>
                  Example: “Summarize the experience and skills in the uploaded
                  CV.”
                </span>
              </div>
            ) : (
              messages.map((message) => (
                <article
                  key={message.id}
                  className={`chat-bubble ${message.role.toLowerCase()}`}
                >
                  <header>
                    {message.role === 'USER' ? 'You' : 'Assistant'}
                  </header>
                  {message.role === 'ASSISTANT' ? (
                    <div className="markdown-content">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {answerText(message.content)}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <p>{message.content}</p>
                  )}
                </article>
              ))
            )}
            {sending && (
              <article className="chat-bubble assistant pending">
                <header>Assistant</header>
                <p>Searching your documents…</p>
              </article>
            )}
          </div>

          <form
            className="chat-composer"
            onSubmit={(event) => void sendQuestion(event)}
          >
            <textarea
              rows={3}
              maxLength={4000}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onComposerKeyDown}
              placeholder="Ask a question about your documents…"
              disabled={sending}
            />
            <div className="chat-composer-actions">
              <small>Enter to send · Shift+Enter for a new line</small>
              <button
                type="submit"
                className="button primary"
                disabled={sending || !draft.trim()}
              >
                {sending ? 'Thinking…' : 'Ask'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
