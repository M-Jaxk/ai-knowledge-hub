import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ConversationStatus,
  MessageRole,
  PlatformRole,
  Prisma,
  TenantRole,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { RagService } from '../rag/rag.service';
import { CreateConversationDto } from './dto/create-conversation.dto';
import { CreateMessageDto } from './dto/create-message.dto';
import { ListConversationsDto } from './dto/list-conversations.dto';
import { ListMessagesDto } from './dto/list-messages.dto';
import { SearchConversationsDto } from './dto/search-conversations.dto';
import { UpdateConversationDto } from './dto/update-conversation.dto';

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rag: RagService,
  ) {}

  async create(user: AuthenticatedUser, input: CreateConversationDto) {
    const tenantId = this.requireTenant(user);
    const title = input.title?.trim() || 'New conversation';
    const conversation = await this.prisma.conversation.create({
      data: {
        tenantId,
        userId: user.userId,
        title,
        status: ConversationStatus.ACTIVE,
      },
    });
    return this.presentConversation(conversation);
  }

  async list(user: AuthenticatedUser, query: ListConversationsDto) {
    const tenantId = this.requireTenant(user);
    const where: Prisma.ConversationWhereInput = {
      tenantId,
      userId: user.userId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.conversation.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.conversation.count({ where }),
    ]);
    return {
      items: items.map((item) => this.presentConversation(item)),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async search(user: AuthenticatedUser, input: SearchConversationsDto) {
    const tenantId = this.requireTenant(user);
    const query = input.query.trim();
    if (!query) throw new BadRequestException('Search query cannot be blank.');
    const items = await this.prisma.message.findMany({
      where: {
        tenantId,
        role: { in: [MessageRole.USER, MessageRole.ASSISTANT] },
        content: { contains: query, mode: 'insensitive' },
        conversation: {
          is: { tenantId, userId: user.userId },
        },
      },
      include: {
        conversation: {
          select: {
            id: true,
            title: true,
            status: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });

    return {
      query,
      results: items.map((message) => ({
        messageId: message.id,
        role: message.role,
        content: this.searchExcerpt(message.content, query),
        createdAt: message.createdAt,
        conversation: message.conversation,
      })),
    };
  }

  async get(user: AuthenticatedUser, id: string) {
    return this.presentConversation(
      await this.requireOwnedConversation(user, id),
    );
  }

  async update(
    user: AuthenticatedUser,
    id: string,
    input: UpdateConversationDto,
  ) {
    await this.requireOwnedConversation(user, id);
    if (input.title === undefined && input.status === undefined) {
      throw new BadRequestException('Provide a title and/or status to update.');
    }
    const updated = await this.prisma.conversation.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
    });
    return this.presentConversation(updated);
  }

  async delete(user: AuthenticatedUser, id: string) {
    const conversation = await this.requireOwnedConversation(user, id);
    await this.prisma.conversation.delete({ where: { id: conversation.id } });
    return { success: true };
  }

  async listMessages(
    user: AuthenticatedUser,
    id: string,
    query: ListMessagesDto,
  ) {
    const conversation = await this.requireOwnedConversation(user, id);
    const where = {
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
    };
    if (query.messageId) {
      const target = await this.prisma.message.findFirst({
        where: { ...where, id: query.messageId },
        include: { citations: true },
      });
      if (!target) throw new NotFoundException('Message not found');

      const beforeWhere: Prisma.MessageWhereInput = {
        ...where,
        OR: [
          { createdAt: { lt: target.createdAt } },
          { createdAt: target.createdAt, id: { lt: target.id } },
        ],
      };
      const afterWhere: Prisma.MessageWhereInput = {
        ...where,
        OR: [
          { createdAt: { gt: target.createdAt } },
          { createdAt: target.createdAt, id: { gt: target.id } },
        ],
      };
      const [before, after, total] = await this.prisma.$transaction([
        this.prisma.message.findMany({
          where: beforeWhere,
          include: { citations: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 20,
        }),
        this.prisma.message.findMany({
          where: afterWhere,
          include: { citations: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 20,
        }),
        this.prisma.message.count({ where }),
      ]);
      const items = [...before.reverse(), target, ...after];
      return {
        conversationId: conversation.id,
        items: items.map((item) => this.presentMessage(item)),
        page: 1,
        limit: items.length,
        total,
      };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.message.findMany({
        where,
        include: { citations: true },
        orderBy: { createdAt: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.message.count({ where }),
    ]);
    return {
      conversationId: conversation.id,
      items: items.map((item) => this.presentMessage(item)),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async sendMessage(
    user: AuthenticatedUser,
    id: string,
    input: CreateMessageDto,
  ) {
    const conversation = await this.requireOwnedConversation(user, id);
    if (conversation.status !== ConversationStatus.ACTIVE) {
      throw new ConflictException(
        'Archived conversations cannot accept new messages.',
      );
    }

    const question = input.message.trim();
    const repliedMessage = input.replyToMessageId
      ? await this.prisma.message.findFirst({
          where: {
            id: input.replyToMessageId,
            tenantId: conversation.tenantId,
            conversationId: conversation.id,
            role: MessageRole.ASSISTANT,
          },
          select: { content: true },
        })
      : null;
    if (input.replyToMessageId && !repliedMessage) {
      throw new NotFoundException('Assistant message to reply to not found');
    }

    const history = await this.prisma.message.findMany({
      where: {
        tenantId: conversation.tenantId,
        conversationId: conversation.id,
        role: { in: [MessageRole.USER, MessageRole.ASSISTANT] },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { role: true, content: true },
    });

    const answer = await this.rag.answer({
      tenantId: conversation.tenantId,
      userId: user.userId,
      role: String(user.role),
      isTenantAdministrator:
        user.platformRole === PlatformRole.SUPER_ADMIN ||
        user.role === TenantRole.TENANT_ADMIN,
      question,
      history: history
        .reverse()
        .map((message) => ({
          role:
            message.role === MessageRole.ASSISTANT
              ? ('assistant' as const)
              : ('user' as const),
          content: message.content,
        }))
        .concat(
          repliedMessage
            ? [
                {
                  role: 'assistant' as const,
                  content: `The user is replying specifically to this earlier assistant response:\n${repliedMessage.content}`,
                },
              ]
            : [],
        ),
      documentIds: input.documentIds,
      topK: input.topK,
    });

    const shouldRename = conversation.title === 'New conversation';
    const nextTitle = shouldRename
      ? this.titleFromQuestion(question)
      : conversation.title;

    const persisted = await this.prisma.$transaction(async (tx) => {
      const userMessage = await tx.message.create({
        data: {
          tenantId: conversation.tenantId,
          conversationId: conversation.id,
          role: MessageRole.USER,
          content: question,
        },
      });

      const assistantMessage = await tx.message.create({
        data: {
          tenantId: conversation.tenantId,
          conversationId: conversation.id,
          role: MessageRole.ASSISTANT,
          content: answer.answer,
          tokenUsage: {
            inputTokens: answer.usage.inputTokens,
            outputTokens: answer.usage.outputTokens,
            model: answer.model,
          },
          citations: {
            create: answer.citations.map((citation) => ({
              documentId: citation.documentId,
              chunkId: citation.chunkId,
              pageNumber: citation.pageNumber,
              excerpt: citation.excerpt,
            })),
          },
        },
        include: { citations: true },
      });

      await tx.conversation.update({
        where: { id: conversation.id },
        data: {
          title: nextTitle,
          updatedAt: new Date(),
        },
      });

      return { userMessage, assistantMessage };
    });

    return {
      conversationId: conversation.id,
      userMessageId: persisted.userMessage.id,
      messageId: persisted.assistantMessage.id,
      answer: persisted.assistantMessage.content,
      citations: persisted.assistantMessage.citations.map((citation) => ({
        documentId: citation.documentId,
        chunkId: citation.chunkId,
        pageNumber: citation.pageNumber,
        excerpt: citation.excerpt,
      })),
      feedback: persisted.assistantMessage.feedback,
      usage: {
        inputTokens: answer.usage.inputTokens,
        outputTokens: answer.usage.outputTokens,
      },
      model: answer.model,
      confidence: null,
    };
  }

  async setMessageFeedback(
    user: AuthenticatedUser,
    conversationId: string,
    messageId: string,
    input: { value: 'LIKE' | 'DISLIKE' },
  ) {
    const conversation = await this.requireOwnedConversation(
      user,
      conversationId,
    );
    const updated = await this.prisma.message.updateMany({
      where: {
        id: messageId,
        tenantId: conversation.tenantId,
        conversationId: conversation.id,
        role: MessageRole.ASSISTANT,
      },
      data: { feedback: input.value },
    });
    if (updated.count !== 1)
      throw new NotFoundException('Assistant message not found');
    return { messageId, feedback: input.value };
  }

  private async requireOwnedConversation(user: AuthenticatedUser, id: string) {
    const tenantId = this.requireTenant(user);
    const conversation = await this.prisma.conversation.findFirst({
      where: { id, tenantId, userId: user.userId },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }

  private requireTenant(user: AuthenticatedUser): string {
    if (!user.tenantId)
      throw new ForbiddenException(
        'Select an active organization to use conversations.',
      );
    return user.tenantId;
  }

  private titleFromQuestion(question: string): string {
    const compact = question.replace(/\s+/g, ' ').trim();
    if (compact.length <= 80) return compact;
    return `${compact.slice(0, 77).trimEnd()}...`;
  }

  private searchExcerpt(content: string, query: string): string {
    const matchIndex = content
      .toLocaleLowerCase()
      .indexOf(query.toLocaleLowerCase());
    const start = Math.max(0, matchIndex - 120);
    const end = Math.min(content.length, start + 360);
    return `${start > 0 ? '…' : ''}${content.slice(start, end).trim()}${end < content.length ? '…' : ''}`;
  }

  private presentConversation(conversation: {
    id: string;
    tenantId: string;
    userId: string;
    title: string;
    status: ConversationStatus;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: conversation.id,
      tenantId: conversation.tenantId,
      userId: conversation.userId,
      title: conversation.title,
      status: conversation.status,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  }

  private presentMessage(message: {
    id: string;
    tenantId: string;
    conversationId: string;
    role: MessageRole;
    content: string;
    feedback: 'LIKE' | 'DISLIKE' | null;
    tokenUsage: Prisma.JsonValue | null;
    createdAt: Date;
    citations: Array<{
      id: string;
      documentId: string;
      chunkId: string;
      pageNumber: number | null;
      excerpt: string;
    }>;
  }) {
    return {
      id: message.id,
      tenantId: message.tenantId,
      conversationId: message.conversationId,
      role: message.role,
      content: message.content,
      feedback: message.feedback,
      tokenUsage: message.tokenUsage,
      createdAt: message.createdAt,
      citations: message.citations.map((citation) => ({
        id: citation.id,
        documentId: citation.documentId,
        chunkId: citation.chunkId,
        pageNumber: citation.pageNumber,
        excerpt: citation.excerpt,
      })),
    };
  }
}
