import {
  createTheme,
  defaultVariantColorsResolver,
  type CSSVariablesResolver,
  type MantineColorsTuple
} from '@mantine/core'

// Warm greys, light to dark. The same ones as in index.css, so change both.
const gray: MantineColorsTuple = [
  '#f8f7f3',
  '#f1efe9',
  '#e6e3db',
  '#d8d4ca',
  '#c9c4b8',
  '#a8a397',
  '#6f6b62',
  '#56534b',
  '#3a3832',
  '#23211e'
]
const dark: MantineColorsTuple = [
  '#e6e3da',
  '#c8c4b9',
  '#a5a094',
  '#7d796e',
  '#403d37',
  '#38352f',
  '#302e2a',
  '#262521',
  '#1b1a17',
  '#141311'
]
// What a primary button is filled with: ink on paper, and paper on ink.
const ink: MantineColorsTuple = [
  '#f8f7f3',
  '#ebe8e0',
  '#d8d4ca',
  '#c9c4b8',
  '#a8a397',
  '#7d796e',
  '#56534b',
  '#3a3832',
  '#2a2824',
  '#161513'
]
// The ctxlayer orange (index 5), for what is on, picked or counted.
const clay: MantineColorsTuple = [
  '#fdf3ea',
  '#fbe3cd',
  '#f8c99d',
  '#f6ae6a',
  '#f0934a',
  '#f38020',
  '#d0621a',
  '#b04a0c',
  '#8c3b0b',
  '#6b2e0b'
]

export const appTheme = createTheme({
  primaryColor: 'ink',
  primaryShade: { light: 8, dark: 1 },
  // Dark text on light fills, such as the primary button in the dark theme.
  autoContrast: true,
  // Mantine picks that text for the light theme only, and ink turns around in the dark one.
  variantColorResolver: (input) => {
    const colors = defaultVariantColorsResolver(input)
    return input.variant === 'filled' && input.color === 'ink'
      ? { ...colors, color: 'var(--mantine-primary-color-contrast)' }
      : colors
  },
  colors: { gray, dark, ink, clay },
  black: '#23211e',
  fontFamily: 'var(--font-body)',
  headings: {
    fontFamily: 'var(--font-heading)',
    fontWeight: '500',
    sizes: {
      h1: { fontSize: '32px', lineHeight: '1.2' },
      h2: { fontSize: '26px', lineHeight: '1.25' },
      h3: { fontSize: '20px', lineHeight: '1.3' }
    }
  },
  defaultRadius: 'md',
  radius: { xs: '4px', sm: '6px', md: '8px', lg: '12px', xl: '16px' },
  cursorType: 'pointer',
  components: {
    Badge: {
      defaultProps: { variant: 'light' },
      styles: { root: { textTransform: 'none', fontWeight: 500 } }
    },
    // The thumb is white, so these need a colour in the dark theme too.
    Switch: { defaultProps: { color: 'clay.7' } },
    Checkbox: { defaultProps: { color: 'clay.7' } },
    Radio: { defaultProps: { color: 'clay.7' } }
  }
})

/** Mantine's links follow our accent, not the ink of the buttons. */
export const cssVariables: CSSVariablesResolver = () => ({
  variables: {},
  light: { '--mantine-color-anchor': 'var(--accent)' },
  dark: { '--mantine-color-anchor': 'var(--accent)' }
})
