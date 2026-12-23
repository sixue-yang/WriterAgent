import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

const config: Config = {
  darkMode: ['class'],
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: 'var(--bg)',
        foreground: 'var(--fg)',
        surface: 'var(--surface)',
        accent: 'var(--accent)'
      },
      fontFamily: {
        sans: ['var(--font-body)'],
        mono: ['var(--font-mono)']
      }
    }
  },
  plugins: [animate]
};

export default config;
