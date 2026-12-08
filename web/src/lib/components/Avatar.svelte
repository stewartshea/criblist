<script lang="ts">
	import { initialsOf, type Member } from '$lib/types';

	export let member: Member | null = null;
	export let size = 24;
	export let ring = false;
</script>

{#if member}
	<span
		class="inline-flex shrink-0 items-center justify-center rounded-full font-semibold {ring
			? 'ring-2 ring-surface'
			: ''}"
		style="width:{size}px;height:{size}px;font-size:{Math.round(size * 0.42)}px;background-color:{member.color ||
			'rgb(var(--c-accent))'};color:rgb(var(--c-on-accent))"
		title={member.name}
	>{initialsOf(member.name)}</span>
{/if}
