import type { SVGProps } from "react";
import { PROVIDER_LOGOS } from "../../common/provider-logos/ProviderLogos";
import type { LocalModelFamily } from "../../../utils/local-transcription.utils";

/**
 * `nvidia.svg`, the NVIDIA eye mark.
 *
 * Artwork: `nvidia` from the `simple-icons` collection (CC0 1.0), vendored here
 * rather than fetched because `tauri.conf.json` allows `img-src 'self' asset:
 * data: blob:` and nothing else. It is a monochrome glyph published for
 * `currentColor`, so it inherits the row's ink and needs no per-scheme file.
 */
const NvidiaMark = (props: SVGProps<SVGSVGElement>) => (
  <svg
    aria-hidden
    focusable="false"
    viewBox="0 0 24 24"
    fill="currentColor"
    {...props}
  >
    <path d="M8.948 8.798v-1.43a7 7 0 0 1 .424-.018c3.922-.124 6.493 3.374 6.493 3.374s-2.774 3.851-5.75 3.851a3.7 3.7 0 0 1-1.158-.185v-4.346c1.528.185 1.837.857 2.747 2.385l2.04-1.714s-1.492-1.952-4-1.952a6 6 0 0 0-.796.035m0-4.735v2.138l.424-.027c5.45-.185 9.01 4.47 9.01 4.47s-4.08 4.964-8.33 4.964a6.5 6.5 0 0 1-1.095-.097v1.325c.3.035.61.062.91.062c3.957 0 6.82-2.023 9.593-4.408c.459.371 2.34 1.263 2.73 1.652c-2.633 2.208-8.772 3.984-12.253 3.984c-.335 0-.653-.018-.971-.053v1.864H24V4.063zm0 10.326v1.131c-3.657-.654-4.673-4.46-4.673-4.46s1.758-1.944 4.673-2.262v1.237H8.94c-1.528-.186-2.73 1.245-2.73 1.245s.68 2.412 2.739 3.11M2.456 10.9s2.164-3.197 6.5-3.533V6.201C4.153 6.59 0 10.653 0 10.653s2.35 6.802 8.948 7.42v-1.237c-4.84-.6-6.492-5.936-6.492-5.936" />
  </svg>
);

/**
 * `qwen.svg`, the Qwen mark.
 *
 * SenseVoice is published by Alibaba's QwenAudio group, and the project has no
 * logo of its own: its README carries architecture diagrams, not artwork. The
 * Qwen mark is the family's published identity, the same way the NVIDIA eye
 * stands for both Canary and Parakeet. Artwork: `qwen` from the `simple-icons`
 * collection (CC0 1.0), vendored for the same reason as the NVIDIA glyph.
 */
const QwenMark = (props: SVGProps<SVGSVGElement>) => (
  <svg
    aria-hidden
    focusable="false"
    viewBox="0 0 24 24"
    fill="currentColor"
    {...props}
  >
    <path d="M19.92 2.826h-5.906c0-.251-.065-.503-.195-.727l-.791-1.37A1.454 1.454 0 0 0 11.768 0h-1.58a1.454 1.454 0 0 0-1.26.727L6.506 4.92a1.454 1.454 0 0 0 0 1.455l.791 1.37a1.454 1.454 0 0 0 1.26.727h11.361a1.454 1.454 0 0 0 1.26-.727l.791-1.37a1.454 1.454 0 0 0 0-1.455l-.791-1.37a1.454 1.454 0 0 0-1.26-.727ZM.398 9.906l2.952 5.115a1.454 1.454 0 0 0-.533.533l-.791 1.37a1.454 1.454 0 0 0 0 1.455l.791 1.37a1.454 1.454 0 0 0 1.26.727h4.84a1.454 1.454 0 0 0 1.26-.727l.791-1.37a1.454 1.454 0 0 0 0-1.455L5.287 7.085a1.454 1.454 0 0 0-1.26-.727h-1.58a1.454 1.454 0 0 0-1.26.727l-.791 1.37a1.454 1.454 0 0 0 0 1.455Zm15.894 13.368 2.952-5.115c.218.126.467.195.727.195h1.58a1.454 1.454 0 0 0 1.26-.727l.791-1.37a1.454 1.454 0 0 0 0-1.455L21.18 10.61a1.454 1.454 0 0 0-1.26-.727h-1.58a1.454 1.454 0 0 0-1.26.727l-5.681 9.839a1.454 1.454 0 0 0 0 1.455l.791 1.37a1.454 1.454 0 0 0 1.26.726h1.58a1.454 1.454 0 0 0 1.26-.726Z" />
  </svg>
);

/** The publisher mark for a family, or `null` where none is verifiable. */
const FAMILY_MARK: Record<
  LocalModelFamily,
  React.FC<SVGProps<SVGSVGElement>> | null
> = {
  // Whisper is OpenAI's model family; the mark is the one already vendored
  // for the OpenAI provider, so the two surfaces cannot draw it two ways.
  whisper: PROVIDER_LOGOS.openai,
  parakeet: NvidiaMark,
  canary: NvidiaMark,
  sensevoice: QwenMark,
};

/**
 * The identity slot at the head of a catalogue row. Decoration only: the model
 * name beside it is the accessible identifier, so a missing mark costs nothing
 * to a screen reader and the row does not depend on artwork to be understood.
 */
export const ModelMark = ({
  family,
  size,
}: {
  family: LocalModelFamily;
  size: number;
}) => {
  const Mark = FAMILY_MARK[family];
  if (!Mark) {
    return null;
  }
  return <Mark width={size} height={size} aria-hidden focusable="false" />;
};
