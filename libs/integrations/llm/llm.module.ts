import { Module } from '@nestjs/common';
import { LLM_PROVIDER } from './llm-provider';
import { OllamaLLMProvider } from './ollama-llm.provider';

@Module({
  providers: [
    OllamaLLMProvider,
    { provide: LLM_PROVIDER, useExisting: OllamaLLMProvider },
  ],
  exports: [LLM_PROVIDER, OllamaLLMProvider],
})
export class LlmModule {}
