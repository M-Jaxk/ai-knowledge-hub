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
  feedback?: 'LIKE' | 'DISLIKE' | null;
};

type DocumentOption = {
  id: string;
  title: string;
  status: string;
};

type ConversationSearchResult = {
  messageId: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  createdAt: string;
  conversation: Conversation;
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
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    ConversationSearchResult[] | null
  >(null);
  const [jumpTarget, setJumpTarget] = useState<ConversationSearchResult | null>(
    null,
  );
  const [searching, setSearching] = useState(false);
  const [feedbackSavingId, setFeedbackSavingId] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const threadRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const selected = conversations.find((item) => item.id === selectedId) ?? null;
  const completedDocuments = documents.filter(
    (document) => document.status === 'COMPLETED',
  );
  const isLanding =
    !loadingList &&
    !loadingMessages &&
    conversations.length === 0 &&
    messages.length === 0;
  const suggestedQuestions = [
    'Summarize the key points in my documents',
    'What skills and experience are listed in my CV?',
    'Find the main policies in my documents',
  ];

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

  async function searchConversations(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = searchQuery.trim();
    if (!query || searching) return;
    setSearching(true);
    setError('');
    try {
      const params = new URLSearchParams({ query });
      const result = await request<{ results: ConversationSearchResult[] }>(
        `/conversations/search?${params.toString()}`,
      );
      setSearchResults(result.results);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not search conversation history.',
      );
    } finally {
      setSearching(false);
    }
  }

  async function saveFeedback(message: ChatMessage, value: 'LIKE' | 'DISLIKE') {
    if (!selectedId || feedbackSavingId) return;
    setFeedbackSavingId(message.id);
    setError('');
    try {
      const result = await request<{ feedback: 'LIKE' | 'DISLIKE' }>(
        `/conversations/${selectedId}/messages/${message.id}/feedback`,
        { method: 'PATCH', body: JSON.stringify({ value }) },
      );
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id
            ? { ...item, feedback: result.feedback }
            : item,
        ),
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not save response feedback.',
      );
    } finally {
      setFeedbackSavingId(null);
    }
  }

  async function copyAnswer(content: string) {
    try {
      await navigator.clipboard.writeText(answerText(content));
      setNotice('Response copied to clipboard.');
      setError('');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `Could not copy response: ${caught.message}`
          : 'Could not copy response.',
      );
    }
  }

  function replyTo(message: ChatMessage) {
    setReplyingTo(message);
    composerRef.current?.focus();
    composerRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  }

  function openSearchResult(result: ConversationSearchResult) {
    setConversations((current) => [
      result.conversation,
      ...current.filter((item) => item.id !== result.conversation.id),
    ]);
    setJumpTarget(result);
    setSelectedId(result.conversation.id);
    setSearchResults(null);
    if (selectedId === result.conversation.id) {
      void loadMessages(result.conversation.id, result.messageId);
    }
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

  async function loadMessages(
    conversationId: string,
    aroundMessageId?: string,
  ) {
    setLoadingMessages(true);
    try {
      const params = new URLSearchParams({ page: '1', limit: '100' });
      if (aroundMessageId) params.set('messageId', aroundMessageId);
      const result = await request<{ items: ChatMessage[] }>(
        `/conversations/${conversationId}/messages?${params.toString()}`,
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
    setReplyingTo(null);
    void loadMessages(
      selectedId,
      jumpTarget?.conversation.id === selectedId
        ? jumpTarget.messageId
        : undefined,
    );
  }, [selectedId]);

  useEffect(() => {
    const node = threadRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, sending]);

  useEffect(() => {
    if (
      !jumpTarget ||
      loadingMessages ||
      selectedId !== jumpTarget.conversation.id
    ) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const message = document.getElementById(
        `chat-message-${jumpTarget.messageId}`,
      );
      if (!message) return;
      message.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => setJumpTarget(null), 2500);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [jumpTarget, loadingMessages, messages, selectedId]);

  async function startConversation() {
    setError('');
    setNotice('');
    setReplyingTo(null);
    try {
      const created = await request<Conversation>('/conversations', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConversations((current) => [
        created,
        ...current.filter((item) => item.id !== created.id),
      ]);
      setReplyingTo(null);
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
        feedback: 'LIKE' | 'DISLIKE' | null;
        model: string;
      }>(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          message: question,
          ...(selectedDocumentIds.length > 0
            ? { documentIds: selectedDocumentIds }
            : {}),
          ...(replyingTo ? { replyToMessageId: replyingTo.id } : {}),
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
          feedback: answer.feedback,
        },
      ]);
      setReplyingTo(null);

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

  const composer = (
    <form
      className="chat-composer"
      data-landing={isLanding}
      onSubmit={(event) => void sendQuestion(event)}
    >
      {replyingTo && (
        <div className="reply-context">
          <span>Replying to this response</span>
          <p>{answerText(replyingTo.content).slice(0, 180)}</p>
          <button
            type="button"
            onClick={() => setReplyingTo(null)}
            aria-label="Cancel reply"
          >
            ×
          </button>
        </div>
      )}
      <textarea
        ref={composerRef}
        rows={3}
        maxLength={4000}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onComposerKeyDown}
        placeholder="Type your question in plain language…"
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
  );

  return (
    <div className="chat-app">
      <header className="chat-global-header">
        <h1>Ask a Question</h1>
        <form
          className="chat-search-form"
          onSubmit={(event) => void searchConversations(event)}
        >
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search past conversations…"
            aria-label="Search past conversations"
          />
          <button
            type="submit"
            className="button primary"
            disabled={searching || !searchQuery.trim()}
          >
            {searching ? 'Searching…' : 'Search'}
          </button>
        </form>
        <div className="chat-global-user">
          <span className="chat-global-avatar" aria-hidden="true">
            {session.user.name.slice(0, 1).toUpperCase()}
          </span>
          <span>{session.user.name}</span>
        </div>
      </header>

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
      {searchResults && (
        <section className="chat-search-results" aria-live="polite">
          <div className="chat-search-results-heading">
            <div>
              <h2>Search results</h2>
              <p>
                {searchResults.length} matching message
                {searchResults.length === 1 ? '' : 's'} for “{searchQuery}”
              </p>
            </div>
            <button
              type="button"
              className="button secondary small"
              onClick={() => setSearchResults(null)}
            >
              Close
            </button>
          </div>
          {searchResults.length === 0 ? (
            <p className="chat-search-empty">
              No matching messages were found in your conversation history.
            </p>
          ) : (
            <div className="chat-search-result-list">
              {searchResults.map((result) => (
                <article key={result.messageId} className="chat-search-result">
                  <strong>{result.conversation.title}</strong>
                  <small>
                    {result.role === 'USER' ? 'You' : 'Assistant'} ·{' '}
                    {new Date(result.createdAt).toLocaleString()}
                  </small>
                  <p>{result.content}</p>
                  <button
                    type="button"
                    onClick={() => openSearchResult(result)}
                  >
                    Open conversation
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {isLanding ? (
        <section className="chat-landing">
          <div className="landing-intro">
            <span className="landing-sparkle" aria-hidden="true">
              ✧
            </span>
            <h2>
              Ask anything about {session.tenant?.name ?? 'your knowledge base'}
            </h2>
            <p>
              Ask questions about your authorized documents or find a previous
              conversation.
            </p>
          </div>
          {composer}
          {completedDocuments.length > 0 && (
            <div className="landing-sources">
              <div className="landing-section-title">
                <span>KNOWLEDGE SOURCES</span>
                <button
                  type="button"
                  onClick={() => setSelectedDocumentIds([])}
                >
                  {selectedDocumentIds.length === 0
                    ? 'All documents selected'
                    : 'Clear selection'}
                </button>
              </div>
              <div className="landing-document-grid">
                {completedDocuments.slice(0, 4).map((document, index) => (
                  <button
                    key={document.id}
                    type="button"
                    className={`landing-document-card tone-${index % 4} ${selectedDocumentIds.includes(document.id) ? 'selected' : ''}`}
                    aria-pressed={selectedDocumentIds.includes(document.id)}
                    onClick={() => toggleDocument(document.id)}
                  >
                    <span className="landing-document-icon" aria-hidden="true">
                      ▤
                    </span>
                    <strong>{document.title}</strong>
                    <small>
                      {selectedDocumentIds.includes(document.id)
                        ? 'Selected for search'
                        : 'Ready to search'}
                    </small>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="landing-suggestions">
            <h3>TRY ASKING</h3>
            {suggestedQuestions.map((question) => (
              <button
                key={question}
                type="button"
                onClick={() => setDraft(question)}
              >
                <span aria-hidden="true">⌕</span>
                {question}
              </button>
            ))}
          </div>
        </section>
      ) : (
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
              <button
                type="button"
                className="button primary small"
                onClick={() => void startConversation()}
              >
                New chat
              </button>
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
                    Example: “Summarize the experience and skills in the
                    uploaded CV.”
                  </span>
                </div>
              ) : (
                messages.map((message) => (
                  <article
                    key={message.id}
                    id={`chat-message-${message.id}`}
                    className={`chat-bubble ${message.role.toLowerCase()}`}
                    data-search-match={jumpTarget?.messageId === message.id}
                  >
                    <header>
                      {message.role === 'USER' ? 'You' : 'Assistant'}
                    </header>
                    {message.role === 'ASSISTANT' ? (
                      <>
                        <div className="markdown-content">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {answerText(message.content)}
                          </ReactMarkdown>
                        </div>
                        {message.id.startsWith('local-') ? null : (
                          <div
                            className="response-actions"
                            aria-label="Response actions"
                          >
                            <button
                              type="button"
                              className={
                                message.feedback === 'LIKE' ? 'selected' : ''
                              }
                              aria-label="Like response"
                              aria-pressed={message.feedback === 'LIKE'}
                              disabled={feedbackSavingId === message.id}
                              onClick={() => void saveFeedback(message, 'LIKE')}
                            >
                              👍
                            </button>
                            <button
                              type="button"
                              className={
                                message.feedback === 'DISLIKE' ? 'selected' : ''
                              }
                              aria-label="Dislike response"
                              aria-pressed={message.feedback === 'DISLIKE'}
                              disabled={feedbackSavingId === message.id}
                              onClick={() =>
                                void saveFeedback(message, 'DISLIKE')
                              }
                            >
                              👎
                            </button>
                            <button
                              type="button"
                              aria-label="Copy response"
                              onClick={() => void copyAnswer(message.content)}
                            >
                              Copy
                            </button>
                            <button
                              type="button"
                              aria-label="Reply to response"
                              onClick={() => replyTo(message)}
                            >
                              Reply
                            </button>
                          </div>
                        )}
                      </>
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
            {composer}
          </section>
        </div>
      )}
    </div>
  );
}
