<script lang="ts">
	/**
	 * The full CribList mascot emblem (Option C):
	 * Sibling to CribTracker's MascotLogo — one of the cool shades-wearing
	 * CribTracker characters inside a warm cream sunburst crest, holding up
	 * the giant gold VIP CribList board with a bold teal check-seal and coral
	 * 4-point sparkle star.
	 */
	export let size = 156;
</script>

<svg
	width={size}
	height={Math.round((size * 224) / 360)}
	viewBox="46 14 348 216"
	role="img"
	aria-label="CribList mascot"
	class="block shrink-0"
>
	<defs>
		<clipPath id="cl-mascot-badge-clip">
			<rect x="64" y="24" width="312" height="194" rx="34" />
		</clipPath>
	</defs>

	<!-- Warm cream badge background with bold ink outline -->
	<rect
		x="64"
		y="24"
		width="312"
		height="194"
		rx="34"
		fill="#FFF6E5"
		stroke="#241B18"
		stroke-width="5.5"
	/>

	<g clip-path="url(#cl-mascot-badge-clip)">
		<!-- Warm sunburst rings matching CribTracker -->
		<circle cx="220" cy="222" r="142" fill="#FDE6BD" opacity="0.8" />
		<circle cx="220" cy="222" r="98" fill="#FAD79B" opacity="0.58" />
		<!-- Top accent stripe -->
		<rect x="60" y="24" width="320" height="14" fill="#2F8F83" opacity="0.92" />

		<!-- Left: Cool CribTracker character in Wayfarer shades -->
		<g transform="translate(-8, 6)">
			<!-- Torso / sweater -->
			<path
				d="M 108 158 Q 110 142 154 142 Q 198 142 200 158 L 204 218 L 104 218 Z"
				fill="#2F8F83"
				stroke="#241B18"
				stroke-width="4.5"
				stroke-linejoin="round"
			/>
			<!-- Collar trim -->
			<path d="M 133 143 Q 154 157 175 143" fill="none" stroke="#FFF6E5" stroke-width="4" stroke-linecap="round" />
			<path d="M 132 143 Q 154 158 176 143" fill="none" stroke="#241B18" stroke-width="2.5" stroke-linecap="round" />
			<!-- Gold VIP button on shirt -->
			<circle cx="154" cy="194" r="5" fill="#F4C152" stroke="#241B18" stroke-width="2" />

			<!-- Left shoulder & crossed arm -->
			<path
				d="M 112 152 Q 94 158 94 176 L 116 179 Z"
				fill="#2F8F83"
				stroke="#241B18"
				stroke-width="4.5"
				stroke-linejoin="round"
			/>
			<path
				d="M 110 172 Q 100 192 124 196 L 176 192 Q 190 191 190 180 Q 190 170 176 172 L 128 176"
				fill="#FAD6B8"
				stroke="#241B18"
				stroke-width="4.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>

			<!-- Ears & Head -->
			<circle cx="110" cy="108" r="10.5" fill="#FAD6B8" stroke="#241B18" stroke-width="4.5" />
			<circle cx="198" cy="108" r="10.5" fill="#FAD6B8" stroke="#241B18" stroke-width="4.5" />
			<ellipse cx="154" cy="104" rx="44" ry="40" fill="#FAD6B8" stroke="#241B18" stroke-width="4.5" />

			<!-- Hair curl -->
			<path
				d="M 145 66 C 139 47 166 41 171 56 C 174 64 163 69 159 63 C 156 59 162 55 164 58"
				fill="#6B4226"
				stroke="#241B18"
				stroke-width="4.2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
			<path
				d="M 137 68 C 132 57 143 53 147 63"
				fill="#6B4226"
				stroke="#241B18"
				stroke-width="3.8"
				stroke-linecap="round"
			/>

			<!-- Rosy cheeks, nose, confident smirk -->
			<ellipse cx="124" cy="118" rx="8" ry="4.5" fill="#F28482" opacity="0.55" />
			<ellipse cx="184" cy="118" rx="8" ry="4.5" fill="#F28482" opacity="0.55" />
			<path d="M 151 113 Q 154 116 157 113" fill="none" stroke="#C88B68" stroke-width="3" stroke-linecap="round" />
			<path d="M 142 125 Q 155 134 167 122" fill="none" stroke="#241B18" stroke-width="4" stroke-linecap="round" />

			<!-- Signature tilted Wayfarer shades -->
			<g transform="rotate(-4 154 101)">
				<path d="M 110 92 L 198 92" stroke="#241B18" stroke-width="6" stroke-linecap="round" />
				<path
					d="M 114 91 L 148 91 L 145 110 Q 144 117 131 117 Q 117 117 115 108 Z"
					fill="#1D1A22"
					stroke="#241B18"
					stroke-width="4"
					stroke-linejoin="round"
				/>
				<path
					d="M 160 91 L 194 91 L 193 108 Q 191 117 177 117 Q 164 117 163 110 Z"
					fill="#1D1A22"
					stroke="#241B18"
					stroke-width="4"
					stroke-linejoin="round"
				/>
				<path d="M 147 96 Q 154 93 161 96" fill="none" stroke="#241B18" stroke-width="5" stroke-linecap="round" />
				<path d="M 122 110 L 132 96 M 130 111 L 138 100" stroke="#FFFFFF" stroke-width="3.2" stroke-linecap="round" opacity="0.88" />
				<path d="M 168 110 L 178 96 M 176 111 L 184 100" stroke="#FFFFFF" stroke-width="3.2" stroke-linecap="round" opacity="0.88" />
				<circle cx="118" cy="96" r="2" fill="#F4C152" />
				<circle cx="190" cy="96" r="2" fill="#F4C152" />
			</g>
		</g>

		<!-- Right: Giant Tilted Gold VIP Check & Kanban Board -->
		<g transform="rotate(4 282 122)">
			<!-- Board card body -->
			<rect
				x="222"
				y="52"
				width="118"
				height="142"
				rx="18"
				fill="#F4C152"
				stroke="#241B18"
				stroke-width="4.5"
			/>
			<!-- Inner cream card sheet -->
			<rect
				x="232"
				y="62"
				width="98"
				height="122"
				rx="11"
				fill="#FFF6E5"
				stroke="#241B18"
				stroke-width="3.2"
			/>
			<!-- Bold Teal Check Seal (centerpiece) -->
			<circle
				cx="281"
				cy="104"
				r="26"
				fill="#2F8F83"
				stroke="#241B18"
				stroke-width="4"
			/>
			<path
				d="M 269 104 L 277.5 112.5 L 294.5 94.5"
				fill="none"
				stroke="#FFF6E5"
				stroke-width="5.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
			<!-- Task lines / Kanban pill bars below seal -->
			<rect x="248" y="144" width="66" height="8" rx="4" fill="#241B18" />
			<rect x="248" y="160" width="42" height="8" rx="4" fill="#E76F51" />
			<rect x="296" y="160" width="18" height="8" rx="4" fill="#2F8F83" />
		</g>

		<!-- Character's right hand gripping the edge of the VIP board -->
		<ellipse cx="218" cy="144" rx="11" ry="9.5" fill="#FAD6B8" stroke="#241B18" stroke-width="4.2" />
		<path d="M 215 140 L 222 140 M 215 145 L 222 145" stroke="#241B18" stroke-width="2.5" stroke-linecap="round" />
	</g>

	<!-- Outer badge border & bottom shadow bar -->
	<rect
		x="64"
		y="24"
		width="312"
		height="194"
		rx="34"
		fill="none"
		stroke="#241B18"
		stroke-width="5.5"
	/>
	<rect x="74" y="212" width="292" height="11" rx="5.5" fill="#241B18" />

	<!-- Signature 4-point VIP Sparkle Stars -->
	<path
		d="M 340 44 L 345 30 L 350 44 L 364 49 L 350 54 L 345 68 L 340 54 L 326 49 Z"
		fill="#E76F51"
		stroke="#241B18"
		stroke-width="2.8"
		stroke-linejoin="round"
	/>
	<path
		d="M 88 58 L 91.5 48 L 95 58 L 105 61.5 L 95 65 L 91.5 75 L 88 65 L 78 61.5 Z"
		fill="#F4C152"
		stroke="#241B18"
		stroke-width="2.4"
		stroke-linejoin="round"
	/>
</svg>
