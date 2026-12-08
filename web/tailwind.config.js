/** @type {import('tailwindcss').Config} */
export default {
	content: ['./src/**/*.{html,js,svelte,ts}'],
	theme: {
		extend: {
			colors: {
				// Semantic tokens backed by the CribList theme engine (CSS variables in app.css).
				page: 'rgb(var(--c-page) / <alpha-value>)',
				surface: 'rgb(var(--c-surface) / <alpha-value>)',
				surface2: 'rgb(var(--c-surface2) / <alpha-value>)',
				ink: 'rgb(var(--c-ink) / <alpha-value>)',
				'ink-soft': 'rgb(var(--c-ink-soft) / <alpha-value>)',
				link: 'rgb(var(--c-link) / <alpha-value>)',
				primary: 'rgb(var(--c-primary) / <alpha-value>)',
				'primary-hover': 'rgb(var(--c-primary-hover) / <alpha-value>)',
				'on-primary': 'rgb(var(--c-on-primary) / <alpha-value>)',
				accent: 'rgb(var(--c-accent) / <alpha-value>)',
				'on-accent': 'rgb(var(--c-on-accent) / <alpha-value>)',
				'accent-soft': 'rgb(var(--c-accent-soft) / <alpha-value>)',
				line: 'rgb(var(--c-line) / <alpha-value>)',
				'line-soft': 'rgb(var(--c-line-soft) / <alpha-value>)',
				ok: {
					DEFAULT: 'rgb(var(--c-ok-bg) / <alpha-value>)',
					text: 'rgb(var(--c-ok-text) / <alpha-value>)',
					line: 'rgb(var(--c-ok-line) / <alpha-value>)'
				},
				danger: {
					DEFAULT: 'rgb(var(--c-danger-bg) / <alpha-value>)',
					text: 'rgb(var(--c-danger-text) / <alpha-value>)',
					line: 'rgb(var(--c-danger-line) / <alpha-value>)'
				}
			},
			fontFamily: {
				sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
				display: ['Plus Jakarta Sans', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
				mono: ['Fira Mono', 'ui-monospace', 'SFMono-Regular', 'monospace']
			},
			borderRadius: {
				'4xl': '2rem'
			},
			boxShadow: {
				soft: '0 8px 24px rgba(36, 27, 24, 0.08), 0 2px 6px rgba(36, 27, 24, 0.04)',
				card: '0 4px 14px rgba(36, 27, 24, 0.055), 0 1px 2px rgba(36, 27, 24, 0.035)'
			}
		}
	},
	plugins: [require('@tailwindcss/forms')]
};
