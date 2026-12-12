import { describe, it, expect } from 'vitest';
import {
	filterWishlistTasks,
	productLinksForTask,
	wishlistCounts,
	claimStorageKey
} from './wishlist';
import type { WishlistPublicCustomField, WishlistPublicTask } from './types';

function task(over: Partial<WishlistPublicTask> = {}): WishlistPublicTask {
	return {
		id: 1,
		title: 'Car seat',
		notes: null,
		priority: 'normal',
		dueDate: null,
		labels: [],
		columnId: null,
		position: 0,
		completed: false,
		customFields: {},
		subtasks: [],
		claimed: false,
		claimedAt: null,
		claimedByName: null,
		claimedByMe: false,
		claimedNote: null,
		...over
	};
}

describe('wishlist helpers', () => {
	it('counts and filters available vs claimed', () => {
		const tasks = [
			task({ id: 1, claimed: false }),
			task({ id: 2, claimed: true }),
			task({ id: 3, claimed: true })
		];
		expect(wishlistCounts(tasks)).toEqual({ all: 3, available: 1, claimed: 2 });
		expect(filterWishlistTasks(tasks, 'available').map((t) => t.id)).toEqual([1]);
		expect(filterWishlistTasks(tasks, 'claimed').map((t) => t.id)).toEqual([2, 3]);
		expect(filterWishlistTasks(tasks, 'all')).toHaveLength(3);
	});

	it('collects product links from url fields and notes, deduped', () => {
		const fields: WishlistPublicCustomField[] = [
			{ id: 1, key: 'product_link', name: 'Product Link', fieldType: 'url' },
			{ id: 2, key: 'cost', name: 'Cost', fieldType: 'currency' }
		];
		const t = task({
			customFields: { '1': 'https://www.example.com/registry/car-seat' },
			notes: 'Also see https://shop.example.org/swaddles and javascript:alert(1)'
		});
		const links = productLinksForTask(t, fields);
		expect(links.map((l) => l.url)).toEqual([
			'https://www.example.com/registry/car-seat',
			'https://shop.example.org/swaddles'
		]);
		expect(links[0].hostname).toBe('example.com');
		expect(links[0].label).toBe('Buy on example.com');
	});

	it('ignores unsafe or empty url values', () => {
		const fields: WishlistPublicCustomField[] = [
			{ id: 1, key: 'product_link', name: 'Product Link', fieldType: 'url' }
		];
		expect(productLinksForTask(task({ customFields: { '1': 'data:text/html,x' } }), fields)).toEqual(
			[]
		);
		expect(productLinksForTask(task(), fields)).toEqual([]);
	});

	it('namespaces claim secrets per wishlist token', () => {
		expect(claimStorageKey('cl_wish_abc')).toBe('criblist.wishlist.claims.cl_wish_abc');
	});
});
