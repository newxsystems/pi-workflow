// Images of a conversation's entries as the viewer shows them: pinned to their pixel size so loading never moves the page.
import type { ImageContent } from "@earendil-works/pi-ai";
import { imageSize } from "./image-size.ts";

export type ShownImage = {
  readonly mimeType: string;
  readonly src: string;
  readonly width?: number;
  readonly height?: number;
};

const inlineImages = new WeakMap<ImageContent, ShownImage>();

/** An image part as a data URL and its pixel size; made once per part, so a part keeps its image's identity. */
export function shownImage(part: ImageContent): ShownImage {
  let shown = inlineImages.get(part);
  if (shown === undefined) {
    const size = imageSize(part.data);
    const at = `data:${part.mimeType};base64,${part.data}`;
    shown = size === undefined ? { mimeType: part.mimeType, src: at } : { mimeType: part.mimeType, src: at, ...size };
    inlineImages.set(part, shown);
  }
  return shown;
}
