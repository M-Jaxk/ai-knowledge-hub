import { Module } from '@nestjs/common';
import { IMAGE_CAPTION_PROVIDER } from './image-caption-provider';
import { OllamaImageCaptionProvider } from './ollama-image-caption.provider';

@Module({
  providers: [
    OllamaImageCaptionProvider,
    {
      provide: IMAGE_CAPTION_PROVIDER,
      useExisting: OllamaImageCaptionProvider,
    },
  ],
  exports: [IMAGE_CAPTION_PROVIDER],
})
export class VisionModule {}
