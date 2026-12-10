// release-notes.ts
// A tiny, dependency-free reader for GitHub's `--generate-notes` release bodies.
//
// The release workflow lets GitHub generate each release's notes from the merged
// pull requests, so the body is a small, predictable Markdown subset:
//
//   ## What's Changed
//   * feat: something by @handle in https://github.com/.../pull/12
//
//   **Full Changelog**: https://github.com/.../compare/... 
//
// Rather than pull in a Markdown renderer (and turn our own notes into HTML with
// `set:html`), this parses that subset into structured blocks with inline link
// segments, which the component renders as real elements. Nothing from the API
// is ever interpolated as raw HTML.

export interface Segment {
	text: string;
	href?: string;
}

export type NoteBlock =
	| { kind: 'heading'; segments: Segment[] }
	| { kind: 'list'; items: Segment[][] }
	| { kind: 'paragraph'; segments: Segment[] };

// One pass over the text: a `[label](url)` link, a bare URL, or an `@handle`.
const INLINE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s)]+)|@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g;

/** A short, readable label for a bare URL (GitHub PRs/issues/compares mostly). */
export function shortUrlLabel(url: string): string {
	try {
		const parsed = new URL(url);
		if (parsed.hostname === 'www.github.com' || parsed.hostname === 'github.com') {
			const parts = parsed.pathname.split('/').filter(Boolean); // owner/repo/kind/...
			const kind = parts[2];
			const rest = parts.slice(3).join('/');
			if ((kind === 'pull' || kind === 'issues') && /^\d+$/.test(rest)) return `#${rest}`;
			if (kind === 'compare') return decodeURIComponent(rest);
			if (kind === 'releases' && parts[3] === 'tag') return parts.slice(4).join('/');
		}
		return url.replace(/^https?:\/\//, '');
	} catch {
		return url;
	}
}

/** Split one line into text and link segments. `**bold**` markers are dropped. */
export function parseInline(input: string): Segment[] {
	const text = input.replace(/\*\*/g, '').replace(/__/g, '');
	const out: Segment[] = [];
	let last = 0;
	INLINE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = INLINE.exec(text)) !== null) {
		const at = match.index;
		// A word `x@y.z` is not a mention; require a start-of-line or whitespace.
		if (match[4] !== undefined && at > 0 && !/[\s(]/.test(text[at - 1]!)) continue;
		if (at > last) out.push({ text: text.slice(last, at) });
		if (match[1] !== undefined && match[2] !== undefined) {
			out.push({ text: match[1], href: match[2] });
		} else if (match[3] !== undefined) {
			out.push({ text: shortUrlLabel(match[3]), href: match[3] });
		} else if (match[4] !== undefined) {
			out.push({ text: `@${match[4]}`, href: `https://github.com/${match[4]}` });
		}
		last = INLINE.lastIndex;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out.filter((segment) => segment.text.length > 0);
}

/** Group a release body into headings, bullet lists, and paragraphs. */
export function parseReleaseNotes(body: string): NoteBlock[] {
	const blocks: NoteBlock[] = [];
	let list: Segment[][] | null = null;
	const flush = () => {
		if (list && list.length > 0) blocks.push({ kind: 'list', items: list });
		list = null;
	};

	for (const rawLine of body.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line.length === 0) {
			flush();
			continue;
		}
		if (/^#{2,3}\s+/.test(line)) {
			flush();
			blocks.push({ kind: 'heading', segments: parseInline(line.replace(/^#{2,3}\s+/, '')) });
			continue;
		}
		if (/^[*-]\s+/.test(line)) {
			(list ??= []).push(parseInline(line.replace(/^[*-]\s+/, '')));
			continue;
		}
		flush();
		blocks.push({ kind: 'paragraph', segments: parseInline(line) });
	}
	flush();
	return blocks;
}

/**
 * Trim parsed notes for the compact homepage card: keep headings and the first
 * `maxItems` bullet items, and drop trailing paragraph links (the card's own
 * link row covers "full changelog"). `truncated` reports whether items or blocks
 * were dropped so the card can say "…and more".
 */
export function compactNotes(
	blocks: NoteBlock[],
	maxItems = 4,
): { blocks: NoteBlock[]; truncated: boolean } {
	const out: NoteBlock[] = [];
	let items = 0;
	let truncated = blocks.length > 0;
	for (const block of blocks) {
		if (block.kind === 'heading') {
			out.push(block);
			continue;
		}
		if (block.kind === 'list') {
			const room = maxItems - items;
			if (room <= 0) {
				truncated = true;
				break;
			}
			const kept = block.items.slice(0, room);
			if (kept.length < block.items.length) truncated = true;
			items += kept.length;
			if (kept.length > 0) out.push({ kind: 'list', items: kept });
			continue;
		}
		// Paragraph: keep only the ones that are not the trailing changelog link.
		const carriesLink = block.segments.some((s) => s.href);
		if (!carriesLink) out.push(block);
		else truncated = true;
	}
	return { blocks: out, truncated };
}
