// A hover card in the shape of shadcn/ui's base hover-card: Base UI's PreviewCard, styled by plain CSS (no Tailwind).
import { PreviewCard } from "@base-ui/react/preview-card";
import type { ComponentProps, ReactNode } from "react";

export const HoverCard = PreviewCard.Root;

/** The element that opens the card on hover or focus; a `<span>` by default instead of Base UI's `<a>`. */
export function HoverCardTrigger({
  delay = 150,
  closeDelay = 150,
  render = <span tabIndex={0} />,
  ...props
}: ComponentProps<typeof PreviewCard.Trigger>) {
  return <PreviewCard.Trigger delay={delay} closeDelay={closeDelay} render={render} {...props} />;
}

/** The card itself, placed above its trigger by default and kept inside the viewport. */
export function HoverCardContent({
  side = "top",
  align = "start",
  sideOffset = 6,
  className,
  children,
}: {
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <PreviewCard.Portal>
      <PreviewCard.Positioner side={side} align={align} sideOffset={sideOffset} collisionPadding={8}>
        <PreviewCard.Popup className={className === undefined ? "hover-card" : `hover-card ${className}`}>
          {children}
        </PreviewCard.Popup>
      </PreviewCard.Positioner>
    </PreviewCard.Portal>
  );
}
