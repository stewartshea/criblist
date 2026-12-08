<script lang="ts">
	/**
	 * The compact CribList mark (Option C distilled):
	 * A bold check-seal paired with the 4-point VIP sparkle star in the top-right
	 * corner (nodding to Wunderlist's star and the CribList mascot's VIP board).
	 *
	 * Drawn in `currentColor` so it adapts cleanly across all 16 theme presets
	 * at 16–36px, while remaining unmistakably distinct from CribTracker's
	 * roof-and-shades mark on a phone home screen.
	 */
	export let size = 24;
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 32 32"
	aria-hidden="true"
	class="block shrink-0"
	{...$$restProps}
>
	<!-- Bold Check Seal circle -->
	<circle
		cx="14"
		cy="17.5"
		r="10.2"
		fill="none"
		stroke="currentColor"
		stroke-width="2.6"
	/>
	<!-- Crisp Checkmark inside the seal -->
	<path
		d="M9.6 17.6l3 3.1 6.2-6.5"
		fill="none"
		stroke="currentColor"
		stroke-width="2.8"
		stroke-linecap="round"
		stroke-linejoin="round"
	/>
	<!-- 4-point VIP Star in the top-right corner -->
	<path
		d="M25 2.8l1.6 3.7 3.7 1.6-3.7 1.6-1.6 3.7-1.6-3.7-3.7-1.6 3.7-1.6z"
		fill="currentColor"
	/>
</svg>
