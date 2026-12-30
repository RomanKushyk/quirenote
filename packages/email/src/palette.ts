// Mail cannot read a CSS custom property, so the tokens the layout paints are copied here;
// email.test.ts holds every entry to src/index.css, and no other file of the package writes a hex.
export const PALETTE = {
  light: {
    page: '#efeae2',
    card: '#f8f5ef',
    hairline: '#ddd5c8',
    ink: '#1c1a19',
    muted: '#5e5955',
    panel: '#e7e0d5',
    accent: '#8a5a3a',
    'accent-fg': '#f8f5ef',
  },
  dark: {
    page: '#111110',
    card: '#19181a',
    hairline: '#2a282c',
    ink: '#eceae7',
    muted: '#a3a19e',
    panel: '#201f22',
    accent: '#d8b494',
    'accent-fg': '#1c1a19',
  },
} as const;

/** The glass's translucent tokens as mail can hold them. Classic Outlook reads no `rgba()`, so each
 *  bevel is flat, laid over `card`; a glow keeps its channels beside its peak's alpha. */
export const GLASS = {
  light: {
    'glass-bevel-top': '#ffffff',
    'glass-bevel-bottom': '#d5d2cd',
    glow: [
      { rgb: '138,90,58', peak: 0.19 },
      { rgb: '176,122,82', peak: 0.25 },
      { rgb: '74,97,120', peak: 0.185 },
      { rgb: '138,90,58', peak: 0.19 },
    ],
  },
  dark: {
    'glass-bevel-top': '#323133',
    'glass-bevel-bottom': '#141414',
    glow: [
      { rgb: '216,180,148', peak: 0.2 },
      { rgb: '176,122,82', peak: 0.18 },
      { rgb: '147,164,181', peak: 0.16 },
      { rgb: '216,180,148', peak: 0.12 },
    ],
  },
} as const;

/** Light's `shadow-glass`; dark casts none. */
export const SHADOW_GLASS = '0 8px 24px rgba(28,26,25,0.07)';
