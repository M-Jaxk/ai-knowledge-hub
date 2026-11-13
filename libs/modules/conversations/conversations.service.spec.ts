import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConversationStatus,
  MessageRole,
  PlatformRole,
  TenantRole,
} from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import type {
  RagAnswerRequest,
  RagAnswerResult,
  RagService,
} from '../rag/rag.service';
import { ConversationsService } from './conversations.service';

const user: AuthenticatedUser = {
  userId: 'user-1',
  email: 'user@example.com',
  name: 'Test User',
  platformRole: PlatformRole.USER,
  tenantId: 'tenant-1',
  role: TenantRole.EMPLOYEE,
};

describe('ConversationsService', () => {
  it('loads context around a requested history search match', async () => {
    const target = {
      id: 'message-2',
      tenantId: 'tenant-1',
      conversationId: 'conversation-1',
      role: MessageRole.ASSISTANT,
      content: 'The matching answer.',
      feedback: null,
      tokenUsage: null,
      createdAt: new Date('2026-01-02T00:00:00Z'),
      citations: [],
    };
    const older = {
      ...target,
      id: 'message-1',
      role: MessageRole.USER,
      content: 'Earlier question.',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    const newer = {
      ...target,
      id: 'message-3',
      role: MessageRole.USER,
      content: 'Follow-up question.',
      createdAt: new Date('2026-01-03T00:00:00Z'),
    };
    const prisma = {
      conversation: {
        findFirst: async () => ({
          id: 'conversation-1',
          tenantId: 'tenant-1',
          userId: 'user-1',
        }),
      },
      message: {
        findFirst: async () => target,
        findMany: async (args: { orderBy: Array<Record<string, string>> }) =>
          args.orderBy[0]?.createdAt === 'desc' ? [older] : [newer],
        count: async () => 3,
      },
      $transaction: async (operations: Promise<unknown>[]) =>
        Promise.all(operations),
    } as unknown as PrismaService;
    const service = new ConversationsService(prisma, {} as RagService);

    const result = await service.listMessages(user, 'conversation-1', {
      messageId: target.id,
      page: 1,
      limit: 100,
    });

    assert.deepEqual(
      result.items.map((item) => item.id),
      ['message-1', 'message-2', 'message-3'],
    );
    assert.equal(result.total, 3);
  });

  it('searches messages only within the authenticated user’s tenant conversations', async () => {
    let searchWhere: Record<string, unknown> | undefined;
    const conversation = {
      id: 'conversation-1',
      title: 'Leave policy',
      status: ConversationStatus.ACTIVE,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
    };
    const prisma = {
      message: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          searchWhere = args.where;
          return [
            {
              id: 'message-1',
              role: MessageRole.ASSISTANT,
              content: 'Employees receive 20 days of annual leave.',
              createdAt: new Date('2026-01-01T12:00:00Z'),
              conversation,
            },
          ];
        },
      },
    } as unknown as PrismaService;
    const service = new ConversationsService(prisma, {} as RagService);

    const result = await service.search(user, { query: 'annual leave' });

    assert.deepEqual(searchWhere, {
      tenantId: 'tenant-1',
      role: { in: [MessageRole.USER, MessageRole.ASSISTANT] },
      content: { contains: 'annual leave', mode: 'insensitive' },
      conversation: {
        is: { tenantId: 'tenant-1', userId: 'user-1' },
      },
    });
    assert.equal(result.results[0]?.messageId, 'message-1');
    assert.equal(
      result.results[0]?.content,
      'Employees receive 20 days of annual leave.',
    );
    assert.equal(result.results[0]?.conversation.id, 'conversation-1');
  });

  it('updates feedback only on an assistant message in the owned conversation', async () => {
    let updateWhere: Record<string, unknown> | undefined;
    const prisma = {
      conversation: {
        findFirst: async () => ({ id: 'conversation-1', tenantId: 'tenant-1' }),
      },
      message: {
        updateMany: async (args: { where: Record<string, unknown> }) => {
          updateWhere = args.where;
          return { count: 1 };
        },
      },
    } as unknown as PrismaService;
    const service = new ConversationsService(prisma, {} as RagService);

    const result = await service.setMessageFeedback(
      user,
      'conversation-1',
      'message-1',
      {
        value: 'LIKE',
      },
    );

    assert.deepEqual(result, { messageId: 'message-1', feedback: 'LIKE' });
    assert.deepEqual(updateWhere, {
      id: 'message-1',
      tenantId: 'tenant-1',
      conversationId: 'conversation-1',
      role: MessageRole.ASSISTANT,
    });
  });

  it('includes the specifically selected answer as reply context for RAG', async () => {
    let answerRequest: RagAnswerRequest | undefined;
    const assistantMessage = {
      id: 'assistant-message-2',
      tenantId: 'tenant-1',
      conversationId: 'conversation-1',
      role: MessageRole.ASSISTANT,
      content: 'A generated answer',
      feedback: null,
      tokenUsage: null,
      createdAt: new Date(),
      citations: [],
    };
    const transaction = {
      message: {
        create: async ({
          data,
        }: {
          data: { role: MessageRole; content: string };
        }) =>
          data.role === MessageRole.ASSISTANT
            ? assistantMessage
            : { id: 'user-message-2', ...data },
      },
      conversation: { update: async () => undefined },
    };
    const prisma = {
      conversation: {
        findFirst: async () => ({
          id: 'conversation-1',
          tenantId: 'tenant-1',
          userId: 'user-1',
          title: 'Existing conversation',
          status: ConversationStatus.ACTIVE,
        }),
      },
      message: {
        findFirst: async () => ({ content: 'The answer being replied to.' }),
        findMany: async () => [
          { role: MessageRole.USER, content: 'Earlier question' },
          { role: MessageRole.ASSISTANT, content: 'Earlier answer' },
        ],
      },
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) =>
        operation(transaction),
    } as unknown as PrismaService;
    const rag = {
      answer: async (request: RagAnswerRequest): Promise<RagAnswerResult> => {
        answerRequest = request;
        return {
          answer: 'A generated answer',
          citations: [],
          confidence: null,
          usage: { inputTokens: 10, outputTokens: 5 },
          model: 'test-model',
          retrievedChunkCount: 0,
        };
      },
    } as unknown as RagService;
    const service = new ConversationsService(prisma, rag);

    await service.sendMessage(user, 'conversation-1', {
      message: 'Can you clarify this?',
      replyToMessageId: 'assistant-message-1',
    });

    assert.equal(answerRequest?.question, 'Can you clarify this?');
    assert.match(
      answerRequest?.history?.at(-1)?.content ?? '',
      /The user is replying specifically to this earlier assistant response:\nThe answer being replied to\./,
    );
  });
});
