import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

const config: Config = {
  darkMode: ['class'],
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: 'var(--paper)',
        parchment: 'var(--parchment)',
        card: 'var(--card)',
        sunken: 'var(--sunken)',
        track: 'var(--track)',
        'bubble-user': 'var(--bubble-user)',
        'btn-primary': {
          DEFAULT: 'var(--btn-primary-bg)',
          hover: 'var(--btn-primary-hover)',
          fg: 'var(--btn-primary-fg)'
        },
        ink: {
          DEFAULT: 'var(--ink)',
          secondary: 'var(--ink-secondary)',
          muted: 'var(--ink-muted)',
          placeholder: 'var(--ink-placeholder)'
        },
        border: {
          DEFAULT: 'var(--border)',
          strong: 'var(--border-strong)'
        },
        accent: {
          DEFAULT: 'var(--accent)',
          hover: 'var(--accent-hover)',
          soft: 'var(--accent-soft)',
          border: 'var(--accent-border)'
        },
        success: {
          DEFAULT: 'var(--success)',
          soft: 'var(--success-soft)',
          border: 'var(--success-border)'
        },
        warn: {
          DEFAULT: 'var(--warn)',
          ink: 'var(--warn-ink)',
          soft: 'var(--warn-soft)',
          border: 'var(--warn-border)'
        },
        danger: {
          DEFAULT: 'var(--danger)',
          hover: 'var(--danger-hover)',
          ink: 'var(--danger-ink)',
          soft: 'var(--danger-soft)',
          border: 'var(--danger-border)'
        },
        locked: {
          DEFAULT: 'var(--locked)',
          soft: 'var(--locked-soft)',
          border: 'var(--locked-border)'
        },
        diff: {
          'add-bg': 'var(--diff-add-bg)',
          'add-strong': 'var(--diff-add-strong)',
          'add-ink': 'var(--diff-add-ink)',
          'del-bg': 'var(--diff-del-bg)',
          'del-strong': 'var(--diff-del-strong)',
          'del-ink': 'var(--diff-del-ink)'
        },
        // 保留兼容别名
        background: 'var(--bg)',
        foreground: 'var(--fg)',
        surface: 'var(--surface)'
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
