<script lang="ts">
	// Renders a List/Project's icon as a crisp Lucide stroke glyph, resolving a
	// stored slug (or a legacy emoji) to a component via the shared registry.
	// Never renders raw text.
	import { resolveContainerIcon } from '$lib/icons';

	export let icon: string | null | undefined = null;
	export let kind: 'list' | 'project' = 'list';
	export let size = 18;
	export let strokeWidth = 2;
	export let className = '';

	$: resolved = resolveContainerIcon(icon, kind);
</script>

<svelte:component this={resolved} {size} {strokeWidth} class={className} />
