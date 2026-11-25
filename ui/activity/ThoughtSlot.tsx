// A working wheel's latest thought, in a slot below the wheel, and the space it hands to the row after it.
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { SparkIcon } from "./icons.tsx";
import { type ChatItem, plainText, type Words } from "./model.ts";

/** The largest height each wheel's slot reached, by row key: kept across remounts and handed to the next row. */
export type SlotHeights = Map<string, number>;

/** The transcript's slot heights (`Messages`); a wheel outside a transcript keeps its own. */
export const SlotHeightsContext = createContext<SlotHeights | undefined>(undefined);

/** The minimum height of a transcript row taking a finished wheel's place. */
export function handoff(
  heights: SlotHeights,
  before: { readonly item: ChatItem } | undefined,
  last: boolean,
  working: boolean,
): number | undefined {
  if (!last || before?.item.type !== "activity" || before.item.working) return;
  const height = heights.get(before.item.key);
  if (!height) return;
  return working ? height : 0;
}

/** The slot below a wheel: `thought` while it works (`wheelThought`), the handoff once it is done. */
export function ThoughtSlot({ rowKey, thought, working }: { rowKey: string; thought?: Words; working: boolean }) {
  const shared = useContext(SlotHeightsContext);
  const [own] = useState<SlotHeights>(() => new Map());
  const heights = shared ?? own;
  const element = useRef<HTMLDivElement>(null);
  const slot = useRef<Slot>(undefined);
  useLayoutEffect(() => {
    if (!element.current) return;
    const made = new Slot(element.current, rowKey, heights);
    slot.current = made;
    return () => made.dispose();
  }, [rowKey, heights]);
  useLayoutEffect(() => {
    slot.current?.update(thought, working);
  }, [thought, working]);
  return (
    <div ref={element} className="activity-slot" aria-hidden="true">
      <div className="activity-slot-content">
        <span className="activity-slot-icon">
          <SparkIcon />
        </span>
        <div className="activity-slot-window">
          {/* Its words are written by `Slot`: they change in step with the fades, not with each render. */}
          <span className="activity-slot-words" />
        </div>
      </div>
    </div>
  );
}

/** How long words fade out before others come in; `.activity-slot-content.hidden` matches. */
const FADE_OUT = 160;

/** A thought's words without the blank lines and Markdown markers that would push them out of three lines. */
const slotWords = (text: string): string => plainText(text.trim().replace(/\n\s*\n/g, "\n"));

/** The slot's words, height and handoff, kept in step with the fades (React renders its structure once). */
class Slot {
  readonly #element: HTMLDivElement;
  readonly #content: HTMLElement;
  readonly #window: HTMLElement;
  readonly #words: HTMLElement;
  readonly #key: string;
  readonly #heights: SlotHeights;
  #height: number;
  #shown: string | undefined;
  #next: Words | undefined;
  #fading: number | undefined;
  #handedOff = false;
  /** The reader scrolled the words up: they stay where the reader put them until scrolled back to the end. */
  #reading = false;
  readonly #release: () => void;

  constructor(element: HTMLDivElement, key: string, heights: SlotHeights) {
    this.#element = element;
    this.#content = element.querySelector<HTMLElement>(".activity-slot-content")!;
    this.#window = element.querySelector<HTMLElement>(".activity-slot-window")!;
    this.#words = element.querySelector<HTMLElement>(".activity-slot-words")!;
    this.#key = key;
    this.#heights = heights;
    this.#height = heights.get(key) ?? 0;
    element.style.height = `${this.#height}px`;
    // Only the reader's input leaves the end (the slot's own scrolling never does).
    const read = () => {
      this.#reading = true;
    };
    const scrolled = () => {
      if (this.#atEnd()) this.#reading = false;
      this.#edges();
    };
    const area = this.#window;
    area.addEventListener("wheel", read, { passive: true });
    area.addEventListener("touchmove", read, { passive: true });
    area.addEventListener("scroll", scrolled, { passive: true });
    this.#release = () => {
      area.removeEventListener("wheel", read);
      area.removeEventListener("touchmove", read);
      area.removeEventListener("scroll", scrolled);
    };
  }

  update(thought: Words | undefined, working: boolean): void {
    if (!working) {
      this.#handOff();
      return;
    }
    if (!thought) return;
    if (this.#fading !== undefined || (this.#shown !== undefined && thought.id !== this.#shown)) {
      this.#next = thought;
      this.#fadeToNext();
      return;
    }
    this.#show(thought, this.#shown !== undefined);
  }

  #fadeToNext(): void {
    if (this.#fading !== undefined) return;
    this.#content.classList.add("hidden");
    this.#fading = window.setTimeout(() => {
      this.#fading = undefined;
      const next = this.#next;
      this.#next = undefined;
      if (next) this.#show(next, false);
      this.#content.classList.remove("hidden");
    }, FADE_OUT);
  }

  #show(thought: Words, smooth: boolean): void {
    if (thought.id !== this.#shown) this.#reading = false;
    this.#shown = thought.id;
    this.#content.classList.toggle("live", thought.live);
    this.#words.textContent = slotWords(thought.text);
    const end = this.#window.scrollHeight - this.#window.clientHeight;
    const glide = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!this.#reading) this.#window.scrollTo({ top: end, behavior: glide ? "smooth" : "instant" });
    this.#edges();
    const height = Math.max(this.#height, this.#content.offsetHeight);
    if (height === this.#height) return;
    this.#height = height;
    this.#heights.set(this.#key, height);
    this.#element.style.height = `${height}px`;
  }

  #atEnd(): boolean {
    return this.#window.scrollTop >= this.#window.scrollHeight - this.#window.clientHeight - 2;
  }

  #edges(): void {
    this.#window.classList.toggle("more-above", this.#window.scrollTop > 1);
    this.#window.classList.toggle("more-below", !this.#atEnd());
  }

  #handOff(): void {
    if (this.#handedOff) return;
    this.#handedOff = true;
    clearTimeout(this.#fading);
    this.#fading = undefined;
    this.#content.classList.add("hidden");
    this.#element.classList.add("handed-off");
    this.#element.style.height = "0px";
  }

  dispose(): void {
    clearTimeout(this.#fading);
    this.#release();
  }
}
