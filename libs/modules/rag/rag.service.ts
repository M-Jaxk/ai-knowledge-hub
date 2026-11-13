import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LLM_PROVIDER, type LLMMessage, type LLMProvider } from '../../integrations/llm/llm-provider';
import { RetrievalService } from '../retrieval/retrieval.service';
import { validateCitations, type ValidatedCitation } from './rag-citations';
import { buildRagContext, buildRagSystemPrompt, numberRetrievedChunks } from './rag-prompt';

export interface RagHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface RagAnswerRequest {
  tenantId: string;
  userId: string;
  role: string;
  isTenantAdministrator: boolean;
  question: string;
  history?: RagHistoryMessage[];
  documentIds?: string[];
  topK?: number;
}

export interface RagAnswerResult {
  answer: string;
  citations: ValidatedCitation[];
  confidence: null;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
  };
  model: string;
  retrievedChunkCount: number;
}

@Injectable()
export class RagService {
  private readonly defaultTopK: number;
  private readonly historyLimit: number;

  constructor(
    private readonly retrieval: RetrievalService,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProvider,
    config: ConfigService,
  ) {
    this.defaultTopK = config.get<number>('RAG_TOP_K', 5);
    this.historyLimit = config.get<number>('RAG_HISTORY_MESSAGE_LIMIT', 8);
  }

  async answer(request: RagAnswerRequest): Promise<RagAnswerResult> {
    const question = request.question.trim();
    const topK = request.topK ?? this.defaultTopK;
    const chunks = await this.retrieval.retrieve({
      tenantId: request.tenantId,
      userId: request.userId,
      role: request.role,
      isTenantAdministrator: request.isTenantAdministrator,
      query: question,
      topK,
      documentIds: request.documentIds,
    });

    const numbered = numberRetrievedChunks(chunks);
    const systemPrompt = buildRagSystemPrompt(buildRagContext(numbered));
    const history = (request.history ?? [])
      .filter((message) => message.content.trim().length > 0)
      .slice(-this.historyLimit)
      .map((message) => ({
        role: message.role,
        content: message.content.trim(),
      })) satisfies LLMMessage[];

    const response = await this.llm.generateResponse({
      messages: [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: question },
      ],
    });

    const { cleanedAnswer, citations } = validateCitations(response.content, numbered);
    return {
      answer: cleanedAnswer,
      citations,
      confidence: null,
      usage: response.usage,
      model: response.model,
      retrievedChunkCount: chunks.length,
    };
  }
}
