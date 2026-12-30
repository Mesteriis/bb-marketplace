/** Overlay scrollbars on macOS can be invisible. An inactive timeline leaves the hint hidden. */
export const SCROLL_HINT = `
@supports (animation-timeline:scroll()) {
  @keyframes imperium-more-below { from, 96% {opacity:1} to {opacity:0} }
  dialog:is([data-part=decision],[data-part=accept-window])::after {
    content:""; display:block; position:sticky; bottom:0; height:32px; margin-top:-32px;
    pointer-events:none; opacity:0;
    background:
      linear-gradient(45deg,transparent 42%,var(--foreground) 43% 58%,transparent 59%) calc(50% - 4px) 70% / 8px 8px no-repeat,
      linear-gradient(-45deg,transparent 42%,var(--foreground) 43% 58%,transparent 59%) calc(50% + 4px) 70% / 8px 8px no-repeat,
      linear-gradient(transparent,var(--background) 68%);
    animation:imperium-more-below linear both;
    animation-timeline:scroll(nearest block);
  }
}
`;
