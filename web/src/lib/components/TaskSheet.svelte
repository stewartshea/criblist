<script lang="ts">
	// The task detail surface. On mobile it is a vaul bottom drawer that rises
	// and can be swiped away; on desktop it is a Wunderlist-style right-hand
	// panel. Both host the shared TaskForm body.
	import { Drawer } from 'vaul-svelte';
	import { fly } from 'svelte/transition';
	import { uiStore, uiActions, isDesktop } from '$lib/stores/ui';
	import TaskForm from './TaskForm.svelte';
</script>

{#if $uiStore.sheetTaskId !== null}
	{#if $isDesktop}
		<aside
			class="fixed inset-y-0 right-0 z-40 flex w-[420px] max-w-[92vw] flex-col border-l border-line bg-surface shadow-soft"
			in:fly={{ x: 420, duration: 220 }}
			out:fly={{ x: 420, duration: 160 }}
			aria-label="Task details"
		>
			<div class="min-h-0 flex-1 overflow-y-auto p-4">
				<TaskForm taskId={$uiStore.sheetTaskId} onClose={() => uiActions.closeSheet()} />
			</div>
		</aside>
	{:else}
		<Drawer.Root
			open={true}
			onOpenChange={(o) => {
				if (!o) uiActions.closeSheet();
			}}
			dismissible={true}
			shouldScaleBackground={false}
		>
			<Drawer.Portal>
				<Drawer.Overlay class="fixed inset-0 z-50 bg-ink/50" />
				<Drawer.Content
					class="fixed inset-x-0 bottom-0 z-50 flex flex-col rounded-t-3xl bg-surface outline-none"
					style="max-height: 92dvh;"
				>
					<div class="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-line"></div>
					<div class="min-h-0 flex-1 overflow-y-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
						<div class="sr-only">
							<Drawer.Title>Task details</Drawer.Title>
						</div>
						<TaskForm taskId={$uiStore.sheetTaskId} onClose={() => uiActions.closeSheet()} />
					</div>
				</Drawer.Content>
			</Drawer.Portal>
		</Drawer.Root>
	{/if}
{/if}
