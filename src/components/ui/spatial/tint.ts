/**
 * Text colour for a small label sitting on a tint of its own colour (protocol
 * and method chips, status pill, sub-tab badges). The pure accent tone on its
 * tint measures under 4.5:1 at these sizes, so it is mixed toward the theme's
 * text colour, which works in light and dark alike. One place to tune it.
 */
export function onTintText(colour: string): string {
  return `color-mix(in srgb, ${colour} 75%, var(--sp-text))`;
}
