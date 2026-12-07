/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        // Corporate HRMS palette: deep navy, cool greys, a single accent.
        navy: {
          50: '#F2F6FC',
          100: '#E2EAF6',
          200: '#C3D3EB',
          300: '#94B0D8',
          400: '#5E85BF',
          500: '#3A66A5',
          600: '#2A4E85',
          700: '#1C3A68',
          800: '#132A4E',
          900: '#0B2545',
          950: '#061629',
        },
        slateish: {
          50: '#F8FAFC',
          100: '#F1F4F8',
          200: '#E4E9F0',
          300: '#CBD4E0',
          400: '#94A3B8',
          500: '#64748B',
          600: '#475569',
          700: '#334155',
          800: '#1E293B',
          900: '#0F172A',
        },
        accent: {
          DEFAULT: '#2E7DF7',
          soft: '#EAF2FE',
          dark: '#1B5FCC',
        },
        success: { DEFAULT: '#1A9E5F', soft: '#E6F6EE', dark: '#137A49' },
        warning: { DEFAULT: '#D98500', soft: '#FDF3E2', dark: '#A66600' },
        danger: { DEFAULT: '#D43D3D', soft: '#FCECEC', dark: '#A82E2E' },
      },
      fontFamily: {
        sans: [
          'Inter',
          '"Segoe UI"',
          'system-ui',
          '-apple-system',
          'Roboto',
          'Helvetica',
          'Arial',
          'sans-serif',
        ],
        mono: ['"JetBrains Mono"', '"Cascadia Code"', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(11, 37, 69, 0.04), 0 4px 16px rgba(11, 37, 69, 0.06)',
        'card-hover': '0 2px 4px rgba(11, 37, 69, 0.06), 0 12px 28px rgba(11, 37, 69, 0.10)',
        sidebar: '2px 0 12px rgba(11, 37, 69, 0.08)',
        pop: '0 12px 40px rgba(11, 37, 69, 0.18)',
      },
      borderRadius: {
        xl: '0.75rem',
        '2xl': '1rem',
        '3xl': '1.5rem',
      },
      keyframes: {
        'fade-in': { from: { opacity: 0 }, to: { opacity: 1 } },
        'slide-up': {
          from: { opacity: 0, transform: 'translateY(8px)' },
          to: { opacity: 1, transform: 'translateY(0)' },
        },
        'slide-in-right': {
          from: { opacity: 0, transform: 'translateX(16px)' },
          to: { opacity: 1, transform: 'translateX(0)' },
        },
        shimmer: {
          '100%': { transform: 'translateX(100%)' },
        },
        'pulse-ring': {
          '0%': { transform: 'scale(0.9)', opacity: 0.7 },
          '70%': { transform: 'scale(1.25)', opacity: 0 },
          '100%': { transform: 'scale(1.25)', opacity: 0 },
        },
      },
      animation: {
        'fade-in': 'fade-in 200ms ease-out',
        'slide-up': 'slide-up 240ms cubic-bezier(0.22, 1, 0.36, 1)',
        'slide-in-right': 'slide-in-right 240ms cubic-bezier(0.22, 1, 0.36, 1)',
        shimmer: 'shimmer 1.6s infinite',
        'pulse-ring': 'pulse-ring 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite',
      },
    },
  },
  plugins: [],
};
