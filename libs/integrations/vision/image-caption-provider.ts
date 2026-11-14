export const IMAGE_CAPTION_PROVIDER = Symbol('IMAGE_CAPTION_PROVIDER');

export interface ImageCaptionProvider {
  describeImage(image: Buffer): Promise<string>;
}
