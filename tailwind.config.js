const token = (name) => `rgb(var(--${name}) / <alpha-value>)`

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    // Soft shapes: pills for controls, 22px cards, a 36px frame.
    borderRadius: { none: '0', sm: '8px', DEFAULT: '12px', md: '14px', lg: '18px', xl: '22px', '2xl': '26px', '3xl': '32px', full: '9999px' },
    // Every border is a thin 1px line unless a class says otherwise.
    borderWidth: { DEFAULT: '1px', 0: '0', 1: '1px', 2: '2px', 3: '3px', 4: '4px', 8: '8px' },
    extend: {
      colors: {
        canvas: token('bg'),
        panel: token('panel'),
        raised: token('panel2'),
        line: token('line'),
        control: token('control'),
        ink: token('fg'),
        mute: token('muted'),
        accent: token('accent'),
        'accent-ink': token('accent-fg'),
        brand: token('brand'),
        up: token('up'),
        down: token('down'),
        warn: token('warn'),
        'pill-up': token('pill-up'),
        'pill-down': token('pill-down'),
        // The brand palette (src/brand/palette.ts, shown on the Brand Kit page).
        tactora: {
          indigo: { DEFAULT: '#5131FA', 50: '#F0F1FF', 100: '#E0E2FF', 200: '#C2C4FE', 300: '#9696FD', 400: '#6C65FB', 500: '#5131FA', 600: '#3B1BDA', 700: '#351BA7', 800: '#261575', 900: '#140F48', 950: '#0A0A29' },
          periwinkle: '#7FA0FA',
          deep: '#0A0A29',
          ink: '#18171A',
          mist: '#DDE0F0',
        },
      },
      boxShadow: {
        // The old names are kept so every component follows: soft lifts only.
        'hard-sm': '0 1px 2px rgb(var(--shadow) / 0.14)',
        hard: '0 14px 36px -16px rgb(var(--shadow) / 0.32)',
        'hard-lg': '0 34px 80px -30px rgb(var(--shadow) / 0.45)',
        card: '0 10px 30px -18px rgb(var(--shadow) / 0.3)',
      },
      fontFamily: {
        display: ['Geist', 'system-ui', '-apple-system', '"Segoe UI"', 'sans-serif'],
        sans: ['Geist', 'system-ui', '-apple-system', '"Segoe UI"', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
}
