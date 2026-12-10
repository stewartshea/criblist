// src/lib/stores/feedback.ts — the one toast mechanism. A single confirmation,
// warning, or error, fixed top-center, auto-dismissed after 6s.
import { writable } from 'svelte/store';

interface FeedbackState {
	notice: string;
	warn: string;
	error: string;
}

const CLEARED: FeedbackState = { notice: '', warn: '', error: '' };

export const feedback = writable<FeedbackState>({ ...CLEARED });

let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

function armFeedbackTimer(): void {
	if (feedbackTimer) clearTimeout(feedbackTimer);
	feedbackTimer = setTimeout(() => {
		feedbackTimer = undefined;
		feedback.set({ ...CLEARED });
	}, 6000);
}

/** Show a confirmation; replaces anything on screen — the three never stack. */
export function notify(message: string): void {
	feedback.set({ notice: message, warn: '', error: '' });
	armFeedbackTimer();
}

/**
 * Show a warning: something succeeded but a follow-up step did not (e.g. a
 * calendar was added but its first sync failed). Distinct from an error, which
 * means the action itself failed.
 */
export function warn(message: string): void {
	feedback.set({ notice: '', warn: message, error: '' });
	armFeedbackTimer();
}

/** Show an error; replaces anything on screen. */
export function fail(message: string): void {
	feedback.set({ notice: '', warn: '', error: message });
	armFeedbackTimer();
}

/** Dismiss whatever is showing (the toast's own × button). */
export function dismissFeedback(): void {
	if (feedbackTimer) {
		clearTimeout(feedbackTimer);
		feedbackTimer = undefined;
	}
	feedback.set({ ...CLEARED });
}
